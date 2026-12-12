// @vitest-environment jsdom
// The new look: avatars, the black hole, the preview line in the list.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { makeEvent } from '../../src/core/events.ts';
import { foldThread, type ThreadState } from '../../src/core/fold.ts';
import type { BotConfig } from '../../src/harness/harness.ts';
import { AVATARS, avatarOf } from '../../src/registry/avatars.ts';
import type { Api } from '../../web/src/api.ts';
import { Avatar } from '../../web/src/components/Avatar.tsx';
import { ArtDefs, BlackHole } from '../../web/src/components/BlackHole.tsx';
import { BotEditor } from '../../web/src/components/BotEditor.tsx';
import { Sidebar } from '../../web/src/components/Sidebar.tsx';
import { Thread } from '../../web/src/components/Thread.tsx';
import { en } from '../../web/src/i18n/en.ts';

afterEach(cleanup);

const bot = (id: string, name: string, extra: Partial<BotConfig> = {}): BotConfig => ({
  id, name, instructions: '', model: 'fake/fast', mcpServers: [], internalTools: [], sensitiveTools: [], allowedEngines: [], ...extra,
});
const tars = bot('tars', 'Tars', { avatar: 'ringed' });
const plain = bot('plain', 'Plain');

function conversation(threadId: string, botId: string, reply: string): ThreadState {
  const turn = { threadId, turnId: 't1', botId };
  return foldThread(threadId, [
    makeEvent('user.message', { threadId, turnId: null, botId: null }, { text: 'question' }),
    makeEvent('turn.started', turn, { engine: 'fake', model: 'fast' }),
    makeEvent('text.done', turn, { text: reply }),
    makeEvent('turn.completed', turn, {}),
  ]);
}

describe('Avatar', () => {
  test('draws the body it was asked for, hidden from screen readers', () => {
    render(<Avatar kind="comet" />);
    const el = document.querySelector('.av')!;
    expect(el.getAttribute('data-avatar')).toBe('comet');
    expect(el.getAttribute('aria-hidden')).toBe('true');
    expect(el.querySelector('use')!.getAttribute('href')).toBe('#av-comet');
  });

  test('every avatar has a drawing in the shared definitions, and so do the black hole and the mark', () => {
    render(<ArtDefs />);
    for (const kind of AVATARS) expect(document.getElementById(`av-${kind}`), kind).not.toBeNull();
    expect(document.getElementById('blackhole')).not.toBeNull();
    expect(document.getElementById('mark')).not.toBeNull();
  });

  test('the black hole is decoration: hidden from screen readers', () => {
    render(<BlackHole className="x" />);
    const svg = document.querySelector('svg.x')!;
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(svg.querySelector('use')!.getAttribute('href')).toBe('#blackhole');
  });
});

describe('Sidebar: the new look', () => {
  function show(threads: Record<string, ThreadState>, groups = [{ id: 'g-week', title: 'Week', botIds: ['tars', 'plain'], defaultBotId: 'tars' }]) {
    render(
      <Sidebar
        bots={[tars, plain]}
        selectedId="tars"
        activeBotIds={new Set()}
        status="connected"
        loaded
        onSelect={() => {}}
        onNew={() => {}}
        onAddTeam={vi.fn() as never}
        groups={groups}
        threads={threads}
        now={new Date()}
      />,
    );
    return [...document.querySelectorAll('button.bot')];
  }

  test('each bot shows its avatar: the chosen one, or the one from its id', () => {
    const [first, second] = show({});
    expect(first!.querySelector('.av')!.getAttribute('data-avatar')).toBe('ringed');
    expect(second!.querySelector('.av')!.getAttribute('data-avatar')).toBe(avatarOf(plain));
  });

  test('a conversation shows its last line and when; one with no message shows neither', () => {
    const [first, second] = show({ 'dm-tars': conversation('dm-tars', 'tars', 'The pilot is on the 20th.') });
    expect(first!.querySelector('.bot-last')!.textContent).toBe('The pilot is on the 20th.');
    expect(first!.querySelector('.bot-time')!.textContent).toMatch(/^\d\d:\d\d$/);
    expect(first!.querySelector('.bot-name')!.textContent).toBe('Tars');
    expect(second!.querySelector('.bot-last')).toBeNull();
    expect(second!.querySelector('.bot-time')).toBeNull();
  });

  test('a conversation with several bots says who spoke last', () => {
    const buttons = show({ 'g-week': conversation('g-week', 'tars', 'summary ready') });
    expect(buttons[2]!.querySelector('.bot-last')!.textContent).toBe('Tars: summary ready');
    expect(buttons[2]!.querySelector('.av.group')).not.toBeNull();
  });

  test('the brand carries the mark, and the black hole sits behind it', () => {
    show({});
    expect(document.querySelector('.brand use')!.getAttribute('href')).toBe('#mark');
    expect(document.querySelector('.side-art use')!.getAttribute('href')).toBe('#blackhole');
  });

  test('the bot button is still named by the bot', () => {
    show({ 'dm-tars': conversation('dm-tars', 'tars', 'hello') });
    expect(screen.getByRole('button', { name: /^Tars/ })).toBeTruthy();
  });
});

describe('Thread: the new look', () => {
  const streaming = (text: string): ThreadState => {
    const turn = { threadId: 'dm-tars', turnId: 't1', botId: 'tars' };
    return foldThread('dm-tars', [
      makeEvent('user.message', { threadId: 'dm-tars', turnId: null, botId: null }, { text: 'q' }),
      makeEvent('turn.started', turn, { engine: 'fake', model: 'fast' }),
      ...(text === '' ? [] : [makeEvent('text.delta', turn, { text })]),
    ]);
  };

  test('a bot message is signed with the avatar of its bot; the person has none', () => {
    render(<Thread bot={tars} bots={[tars, plain]} thread={conversation('dm-tars', 'tars', 'hi')} onDecide={async () => {}} />);
    const [mine, theirs] = [...document.querySelectorAll('li.message')];
    expect(mine!.querySelector('.av')).toBeNull();
    expect(theirs!.querySelector('.av')!.getAttribute('data-avatar')).toBe('ringed');
    expect(theirs!.querySelector('.author')!.textContent).toBe('Tars');
  });

  test('a turn with no text yet shows the turning ring, named for screen readers', () => {
    render(<Thread bot={tars} bots={[tars]} thread={streaming('')} onDecide={async () => {}} />);
    const ring = document.querySelector('.orbit')!;
    expect(ring.getAttribute('aria-label')).toBe(en.working);
    expect(document.querySelector('.cursor')).toBeNull();
  });

  test('once text arrives the ring gives way to the cursor', () => {
    render(<Thread bot={tars} bots={[tars]} thread={streaming('half')} onDecide={async () => {}} />);
    expect(document.querySelector('.orbit')).toBeNull();
    expect(document.querySelector('.cursor')).not.toBeNull();
  });

  test('an empty conversation shows the black hole above the invitation', () => {
    render(<Thread bot={tars} bots={[tars]} thread={foldThread('dm-tars', [])} onDecide={async () => {}} />);
    expect(document.querySelector('.thread-empty use')!.getAttribute('href')).toBe('#blackhole');
    expect(screen.getByText(en.emptyThread('Tars'))).toBeTruthy();
  });
});

describe('BotEditor: the avatar', () => {
  function fakeApi() {
    return {
      listEngines: vi.fn(async () => [{ id: 'fake', installed: true, loggedIn: true, models: ['fast'] }]),
      listMcpServers: vi.fn(async () => []),
      listInternalTools: vi.fn(async () => []),
      listConnectorTools: vi.fn(async () => []),
      listModels: vi.fn(async () => ({ minScore: { low: 0, medium: 0, high: 0 }, models: [] })),
      createBot: vi.fn(async (input) => ({ id: 'new-bot', ...input })),
      updateBot: vi.fn(async (id, input) => ({ id, ...input })),
      deleteBot: vi.fn(async () => {}),
    } as unknown as Api & { createBot: ReturnType<typeof vi.fn>; updateBot: ReturnType<typeof vi.fn> };
  }
  async function open(api: Api, editing: BotConfig | null) {
    const handlers = { onSaved: vi.fn(), onDeleted: vi.fn(), onCancel: vi.fn() };
    render(<BotEditor api={api} bot={editing} {...handlers} />);
    await screen.findByLabelText(en.editor.name);
    return handlers;
  }
  const options = () => screen.getAllByRole('radio');
  const checked = () => options().filter((option) => option.getAttribute('aria-checked') === 'true').map((option) => option.getAttribute('aria-label'));

  test('eight avatars to pick from, each with a name', async () => {
    await open(fakeApi(), tars);
    expect(screen.getByRole('radiogroup', { name: en.editor.avatar })).toBeTruthy();
    expect(options().map((option) => option.getAttribute('aria-label'))).toEqual(AVATARS.map((kind) => en.editor.avatarNames[kind]));
  });

  test('the one the bot has is marked; a bot with none shows the one from its id', async () => {
    await open(fakeApi(), tars);
    expect(checked()).toEqual([en.editor.avatarNames.ringed]);
    cleanup();
    await open(fakeApi(), plain);
    expect(checked()).toEqual([en.editor.avatarNames[avatarOf(plain)]]);
  });

  test('picking another one sends it on save', async () => {
    const api = fakeApi();
    await open(api, tars);
    fireEvent.click(screen.getByRole('radio', { name: en.editor.avatarNames.pulsar }));
    expect(checked()).toEqual([en.editor.avatarNames.pulsar]);
    fireEvent.click(screen.getByRole('button', { name: en.editor.save }));
    await vi.waitFor(() => expect(api.updateBot).toHaveBeenCalled());
    expect(api.updateBot.mock.calls[0]![1].avatar).toBe('pulsar');
  });

  test('saving without touching it keeps the avatar the bot had, and sends none for a bot that had none', async () => {
    const api = fakeApi();
    await open(api, tars);
    fireEvent.click(screen.getByRole('button', { name: en.editor.save }));
    await vi.waitFor(() => expect(api.updateBot).toHaveBeenCalled());
    expect(api.updateBot.mock.calls[0]![1].avatar).toBe('ringed');
    cleanup();
    const other = fakeApi();
    await open(other, plain);
    fireEvent.click(screen.getByRole('button', { name: en.editor.save }));
    await vi.waitFor(() => expect(other.updateBot).toHaveBeenCalled());
    expect('avatar' in other.updateBot.mock.calls[0]![1]).toBe(false);
  });

  test('a new bot has none marked and is created without one', async () => {
    const api = fakeApi();
    await open(api, null);
    expect(checked()).toEqual([]);
    fireEvent.change(screen.getByLabelText(en.editor.name), { target: { value: 'Newcomer' } });
    fireEvent.click(screen.getByRole('button', { name: en.editor.save }));
    await vi.waitFor(() => expect(api.createBot).toHaveBeenCalled());
    expect('avatar' in api.createBot.mock.calls[0]![0]).toBe(false);
  });
});
