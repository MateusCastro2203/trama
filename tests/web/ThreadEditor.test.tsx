// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { BotConfig } from '../../src/harness/harness.ts';
import { ApiError, type Api, type ThreadConfig } from '../../web/src/api.ts';
import { ThreadEditor } from '../../web/src/components/ThreadEditor.tsx';
import { en } from '../../web/src/i18n/en.ts';

afterEach(cleanup);

const bot = (id: string, name: string): BotConfig => ({ id, name, instructions: '', model: 'fake/fast', mcpServers: [], internalTools: [], sensitiveTools: [], allowedEngines: [] });
const bots = [bot('a', 'Bot A'), bot('b', 'Bot B'), bot('c', 'Bot C')];
const room: ThreadConfig = { id: 'g-sala', title: 'Sala', botIds: ['a', 'b'], defaultBotId: 'a' };
const te = en.threadEditor;

function show(thread: ThreadConfig | null, change: Partial<Pick<Api, 'createThread' | 'updateThread' | 'deleteThread'>> = {}) {
  const api = {
    createThread: vi.fn(async (input) => ({ id: 'g-new', ...input })),
    updateThread: vi.fn(async (id, input) => ({ id, ...input })),
    deleteThread: vi.fn(async () => {}),
    ...change,
  };
  const onSaved = vi.fn();
  const onDeleted = vi.fn();
  const onCancel = vi.fn();
  render(<ThreadEditor api={api as unknown as Api} thread={thread} bots={bots} onSaved={onSaved} onDeleted={onDeleted} onCancel={onCancel} />);
  return { api, onSaved, onDeleted, onCancel };
}
const title = () => screen.getByLabelText(te.title) as HTMLInputElement;
const member = (name: string) => within(screen.getByRole('group', { name: te.members })).getByLabelText(name) as HTMLInputElement;
const defaultBot = () => screen.getByLabelText(te.defaultBot) as HTMLSelectElement;
const options = () => Array.from(defaultBot().options).map((o) => o.textContent);
const save = () => screen.getByRole('button', { name: en.editor.save }) as HTMLButtonElement;

describe('ThreadEditor', () => {
  test('a new conversation: nothing can be saved without a bot; the default is one of the ticked bots', async () => {
    const { api, onSaved } = show(null);
    expect(screen.getByRole('heading', { name: te.titleNew })).toBeTruthy();
    fireEvent.change(title(), { target: { value: 'Padaria' } });
    expect(save().disabled).toBe(true);

    fireEvent.click(member('Bot B'));
    fireEvent.click(member('Bot C'));
    expect(options()).toEqual(['Bot B', 'Bot C']);
    expect(defaultBot().value).toBe('b');
    fireEvent.change(defaultBot(), { target: { value: 'c' } });
    fireEvent.click(save());

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ id: 'g-new', title: 'Padaria', botIds: ['b', 'c'], defaultBotId: 'c' }));
    expect(api.createThread).toHaveBeenCalledWith({ title: 'Padaria', botIds: ['b', 'c'], defaultBotId: 'c' });
  });

  test('editing starts from what the conversation has; taking the default bot out moves the default', async () => {
    const { api, onSaved } = show(room);
    expect(screen.getByRole('heading', { name: te.titleEdit('Sala') })).toBeTruthy();
    expect(title().value).toBe('Sala');
    expect([member('Bot A').checked, member('Bot B').checked, member('Bot C').checked]).toEqual([true, true, false]);

    fireEvent.click(member('Bot A'));
    expect(defaultBot().value).toBe('b');
    expect(options()).toEqual(['Bot B']);
    fireEvent.click(save());
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(api.updateThread).toHaveBeenCalledWith('g-sala', { title: 'Sala', botIds: ['b'], defaultBotId: 'b' });
  });

  test('a field the core refused is pointed at, and what was typed stays', async () => {
    const { onSaved } = show(room, { updateThread: vi.fn(async () => Promise.reject(new ApiError('invalid_thread', 400, 'title'))) });
    fireEvent.change(title(), { target: { value: 'Outra' } });
    fireEvent.click(save());
    expect((await screen.findByRole('alert')).textContent).toBe(te.fieldErrors.title);
    expect(title().value).toBe('Outra');
    expect(title().getAttribute('aria-invalid')).toBe('true');
    expect(onSaved).not.toHaveBeenCalled();
  });

  test('any other failure is said in words', async () => {
    show(room, { updateThread: vi.fn(async () => Promise.reject(new ApiError('turn_active', 409))) });
    fireEvent.click(save());
    expect((await screen.findByRole('alert')).textContent).toBe(en.errors.turn_active);
  });

  test('deleting asks first', async () => {
    const { api, onDeleted } = show(room);
    fireEvent.click(screen.getByRole('button', { name: en.editor.delete }));
    expect(screen.getByText(te.confirmDelete('Sala'))).toBeTruthy();
    expect(api.deleteThread).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: en.editor.confirmNo }));
    fireEvent.click(screen.getByRole('button', { name: en.editor.delete }));
    fireEvent.click(screen.getByRole('button', { name: en.editor.confirmYes }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(api.deleteThread).toHaveBeenCalledWith('g-sala');
  });

  test('a new conversation has nothing to delete; cancel leaves', () => {
    const { onCancel } = show(null);
    expect(screen.queryByRole('button', { name: en.editor.delete })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: en.editor.cancel }));
    expect(onCancel).toHaveBeenCalled();
  });

  test('a bot that was deleted is not kept as a member', () => {
    show({ ...room, botIds: ['a', 'gone'], defaultBotId: 'gone' });
    expect(options()).toEqual(['Bot A']);
    expect(defaultBot().value).toBe('a');
  });
});
