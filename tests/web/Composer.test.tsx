// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ApiError } from '../../web/src/api.ts';
import { Composer } from '../../web/src/components/Composer.tsx';
import { en } from '../../web/src/i18n/en.ts';

afterEach(cleanup);

const members = [
  { id: 'a', name: 'Bot A' },
  { id: 'b', name: 'Bot B' },
];

function Held(props: { sendKey?: 'enter' | 'mod-enter'; start?: string; onSend?: (text: string) => Promise<void>; readOnly?: boolean; mentions?: typeof members }) {
  const [draft, setDraft] = useState(props.start ?? '');
  return (
    <Composer
      botName="Bot A"
      draft={draft}
      onDraftChange={setDraft}
      activeTurnId={null}
      onSend={props.onSend ?? (async () => {})}
      onCancel={async () => {}}
      mentions={props.mentions}
      readOnly={props.readOnly}
      sendKey={props.sendKey}
    />
  );
}
const field = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const mention = (name: string) => screen.getByRole('button', { name: en.mention(name) });

describe('Composer in a conversation with several bots', () => {
  test('a mention button puts @name at the start of what was typed', () => {
    render(<Held start="what is new?" mentions={members} />);
    fireEvent.click(mention('Bot B'));
    expect(field().value).toBe('@Bot B what is new?');
  });

  test('a mention that is already there is replaced, not stacked', () => {
    render(<Held start="@bot a what is new?" mentions={members} />);
    fireEvent.click(mention('Bot B'));
    expect(field().value).toBe('@Bot B what is new?');
    fireEvent.click(mention('Bot A'));
    expect(field().value).toBe('@Bot A what is new?');
  });

  test('on an empty field the mention is ready for the text', () => {
    render(<Held mentions={members} />);
    fireEvent.click(mention('Bot B'));
    expect(field().value).toBe('@Bot B ');
  });

  test('a conversation with one bot has no mention buttons', () => {
    render(<Held />);
    expect(screen.queryByRole('button', { name: en.mention('Bot B') })).toBeNull();
  });

  test('a message to a bot that is not there is refused in words, and the text stays', async () => {
    const onSend = vi.fn(async () => Promise.reject(new ApiError('unknown_addressee', 400)));
    render(<Held start="@ghost hello" onSend={onSend} mentions={members} />);
    fireEvent.click(screen.getByRole('button', { name: en.send }));
    expect((await screen.findByRole('alert')).textContent).toBe(en.errors.unknown_addressee);
    await waitFor(() => expect(field().value).toBe('@ghost hello'));
  });

  test('a conversation whose bots are all gone can only be read', () => {
    render(<Held readOnly mentions={[]} />);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText(en.threadNoBots)).toBeTruthy();
  });
});

describe('Composer: the key that sends', () => {
  test('by default Enter sends and the hint says so', async () => {
    const onSend = vi.fn(async () => {});
    render(<Held start="hi" onSend={onSend} />);
    expect(screen.getByText(en.sendHint)).toBeTruthy();
    fireEvent.keyDown(field(), { key: 'Enter' });
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('hi'));
  });

  test('with Cmd+Enter chosen, Enter alone does not send and Cmd+Enter does', async () => {
    const onSend = vi.fn(async () => {});
    render(<Held start="hi" onSend={onSend} sendKey="mod-enter" />);
    expect(screen.getByText(en.sendHintMod)).toBeTruthy();
    expect(fireEvent.keyDown(field(), { key: 'Enter' })).toBe(true);
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: 'Enter', metaKey: true });
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('hi'));
  });
});
