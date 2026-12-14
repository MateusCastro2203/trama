// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ApiError, type Api, type ScheduleInfo, type ThreadConfig } from '../../web/src/api.ts';
import type { BotConfig } from '../../src/harness/harness.ts';
import { Schedules } from '../../web/src/components/settings/Schedules.tsx';
import { en } from '../../web/src/i18n/en.ts';

afterEach(cleanup);

const ts = en.settings.schedules;
const bot = (id: string, name: string): BotConfig => ({ id, name, instructions: '', model: 'claude/haiku', mcpServers: [], internalTools: [], sensitiveTools: [], allowedEngines: [] });
const bots = [bot('tars', 'Tars'), bot('case', 'Case')];
const groups: ThreadConfig[] = [{ id: 'g-room', title: 'Room', botIds: ['tars'], defaultBotId: 'tars' }];
const schedule = (over: Partial<ScheduleInfo> = {}): ScheduleInfo => ({
  id: 's-1', name: 'Morning notes', botId: 'tars', threadId: 'dm-tars', prompt: 'Summarise my notes.',
  when: { kind: 'weekly', days: [1, 2, 3, 4, 5], time: '09:00' }, enabled: true, createdBy: 'person',
  lastRun: null, nextRun: '2026-12-14T12:00:00.000Z', runs: [], ...over,
});

function show(list: ScheduleInfo[] = [schedule()], change: Partial<Api> = {}, version = 0) {
  const api = {
    listSchedules: vi.fn(async () => ({ schedules: list, today: { started: 3, cap: 48 } })),
    createSchedule: vi.fn(async (input: unknown) => ({ ...schedule(), ...(input as object), id: 's-2' })),
    updateSchedule: vi.fn(async (id: string, patch: unknown) => ({ ...list.find((item) => item.id === id)!, ...(patch as object) })),
    deleteSchedule: vi.fn(async () => {}),
    runSchedule: vi.fn(async () => ({ turnId: 't1' })),
    listThreads: vi.fn(async () => groups),
    ...change,
  };
  const view = render(<Schedules api={api as unknown as Api} bots={bots} version={version} />);
  return { api, rerender: (next: number) => view.rerender(<Schedules api={api as unknown as Api} bots={bots} version={next} />) };
}
const open = async (name: string) => fireEvent.click(await screen.findByRole('button', { name: new RegExp(name) }));

describe('Settings: Schedule', () => {
  test('nothing yet: says so, and offers to make one', async () => {
    show([]);
    expect(await screen.findByText(ts.empty)).toBeTruthy();
    expect(screen.getByRole('button', { name: ts.newSchedule })).toBeTruthy();
  });

  test('the list: bot, name, when, next, state, and the count of the day', async () => {
    show([schedule(), schedule({ id: 's-2', name: 'Old', botId: 'case', threadId: 'dm-case', enabled: false, pausedReason: 'bot_removed', nextRun: null })]);
    const rows = await screen.findAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.className).toContain('schedule');
    expect(within(rows[0]!).getByText('Morning notes').className).toContain('schedule-name');
    expect(rows[0]!.textContent).toContain('Tars');
    expect(rows[0]!.textContent).toContain(ts.on);
    expect(rows[1]!.textContent).toContain(ts.paused);
    expect(rows[1]!.textContent).toContain(ts.pausedReasons.bot_removed);
    expect(screen.getByText(ts.today(3, 48))).toBeTruthy();
  });

  test('a new schedule every 60 minutes is sent as such, in the bot\'s own conversation', async () => {
    const { api } = show([]);
    fireEvent.click(await screen.findByRole('button', { name: ts.newSchedule }));
    fireEvent.change(screen.getByLabelText(ts.name), { target: { value: 'Check' } });
    fireEvent.change(screen.getByLabelText(ts.prompt), { target: { value: '  Look at the tasks.\n' } });
    fireEvent.click(screen.getByRole('button', { name: ts.kinds.every }));
    fireEvent.change(screen.getByLabelText(ts.minutes), { target: { value: '60' } });
    fireEvent.change(screen.getByLabelText(ts.from), { target: { value: '2026-12-14T09:00' } });
    fireEvent.click(screen.getByRole('button', { name: ts.save }));
    await waitFor(() => expect(api.createSchedule).toHaveBeenCalled());
    const sent = vi.mocked(api.createSchedule).mock.calls[0]![0] as Record<string, unknown>;
    expect(sent).toMatchObject({ name: 'Check', botId: 'tars', threadId: 'dm-tars', prompt: '  Look at the tasks.\n', when: { kind: 'every', minutes: 60 } });
    expect((sent.when as { from: string }).from).toMatch(/^2026-12-14T09:00:00[+-]\d{2}:\d{2}$/);
  });

  test('weekly: the days ticked and the hour; once: the moment', async () => {
    const { api } = show([]);
    fireEvent.click(await screen.findByRole('button', { name: ts.newSchedule }));
    fireEvent.change(screen.getByLabelText(ts.name), { target: { value: 'W' } });
    fireEvent.change(screen.getByLabelText(ts.prompt), { target: { value: 'x' } });
    fireEvent.change(screen.getByLabelText(ts.bot), { target: { value: 'case' } });
    fireEvent.click(screen.getByRole('button', { name: ts.kinds.weekly }));
    // A new one starts on the weekdays; three are switched off.
    for (const day of [2, 3, 4]) fireEvent.click(screen.getByRole('button', { name: ts.dayNames[day]! }));
    expect(screen.getByRole('button', { name: ts.dayNames[1]! }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.change(screen.getByLabelText(ts.time), { target: { value: '07:30' } });
    fireEvent.click(screen.getByRole('button', { name: ts.save }));
    await waitFor(() => expect(api.createSchedule).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createSchedule).mock.calls[0]![0]).toMatchObject({ botId: 'case', threadId: 'dm-case', when: { kind: 'weekly', days: [1, 5], time: '07:30' } });
  });

  test('a group the bot is in can be chosen', async () => {
    const { api } = show([]);
    fireEvent.click(await screen.findByRole('button', { name: ts.newSchedule }));
    await screen.findByRole('option', { name: 'Room' });
    fireEvent.change(screen.getByLabelText(ts.thread), { target: { value: 'g-room' } });
    fireEvent.change(screen.getByLabelText(ts.name), { target: { value: 'G' } });
    fireEvent.change(screen.getByLabelText(ts.prompt), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: ts.kinds.once }));
    fireEvent.change(screen.getByLabelText(ts.at), { target: { value: '2026-12-20T10:00' } });
    fireEvent.click(screen.getByRole('button', { name: ts.save }));
    await waitFor(() => expect(api.createSchedule).toHaveBeenCalled());
    expect(vi.mocked(api.createSchedule).mock.calls[0]![0]).toMatchObject({ threadId: 'g-room', when: { kind: 'once' } });
  });

  test('a field the core refuses is shown at that field', async () => {
    show([], { createSchedule: vi.fn(async () => Promise.reject(new ApiError('invalid_schedule', 400, 'prompt'))) });
    fireEvent.click(await screen.findByRole('button', { name: ts.newSchedule }));
    fireEvent.change(screen.getByLabelText(ts.name), { target: { value: 'N' } });
    fireEvent.change(screen.getByLabelText(ts.prompt), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: ts.save }));
    expect(await screen.findByText(ts.fieldErrors.prompt)).toBeTruthy();
    expect(screen.getByLabelText(ts.prompt).getAttribute('aria-invalid')).toBe('true');
  });

  test('an open schedule: pause, run now, and delete after confirming', async () => {
    const { api } = show();
    await open('Morning notes');
    fireEvent.click(screen.getByRole('button', { name: ts.pause }));
    await waitFor(() => expect(api.updateSchedule).toHaveBeenCalledWith('s-1', { enabled: false }));
    fireEvent.click(screen.getByRole('button', { name: ts.runNow }));
    expect(await screen.findByText(ts.ran)).toBeTruthy();
    expect(api.runSchedule).toHaveBeenCalledWith('s-1');
    fireEvent.click(screen.getByRole('button', { name: ts.remove }));
    expect(api.deleteSchedule).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: ts.confirmRemove }));
    await waitFor(() => expect(api.deleteSchedule).toHaveBeenCalledWith('s-1'));
  });

  test('run now over the cap says so', async () => {
    show([schedule()], { runSchedule: vi.fn(async () => Promise.reject(new ApiError('daily_cap', 429))) });
    await open('Morning notes');
    fireEvent.click(screen.getByRole('button', { name: ts.runNow }));
    expect(await screen.findByText(en.errors.daily_cap)).toBeTruthy();
  });

  test('the history tells each outcome and why', async () => {
    show([schedule({ runs: [
      { at: '2026-12-13T15:00:00.000Z', outcome: 'done', turnId: 't3' },
      { at: '2026-12-13T09:00:00.000Z', outcome: 'lost', reason: 'app_closed', count: 4 },
      { at: '2026-12-12T09:00:00.000Z', outcome: 'skipped', reason: 'thread_busy' },
      { at: '2026-12-11T09:00:00.000Z', outcome: 'expired', turnId: 't1' },
    ] })]);
    await open('Morning notes');
    const runs = document.querySelectorAll('.schedule-run');
    expect(runs).toHaveLength(4);
    expect(runs[0]!.textContent).toContain(ts.outcomes.done);
    expect(runs[1]!.textContent).toContain(ts.outcomes.lost);
    expect(runs[1]!.textContent).toContain(ts.reasons.app_closed);
    expect(runs[1]!.textContent).toContain(ts.lostCount(4));
    expect(runs[2]!.textContent).toContain(ts.reasons.thread_busy);
    expect(runs[3]!.textContent).toContain(ts.outcomes.expired);
  });

  test('a change told by the core reads the list again', async () => {
    const { api, rerender } = show();
    await screen.findAllByRole('listitem');
    expect(api.listSchedules).toHaveBeenCalledTimes(1);
    rerender(1);
    await waitFor(() => expect(api.listSchedules).toHaveBeenCalledTimes(2));
  });
});
