// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ApiError, type Api, type SpendingInfo } from '../../web/src/api.ts';
import type { BotConfig } from '../../src/harness/harness.ts';
import { Spending } from '../../web/src/components/settings/Spending.tsx';
import { en } from '../../web/src/i18n/en.ts';

afterEach(cleanup);

const ts = en.settings.spending;
const bot = (id: string, name: string): BotConfig => ({ id, name, instructions: '', model: 'claude/haiku', mcpServers: [], internalTools: [], sensitiveTools: [], allowedEngines: [] });
const bots = [bot('tars', 'Tars'), bot('case', 'Case')];
const row = (turns: number, input: number, output: number, weighted: number, unmeasured = 0) => ({ turns, inputTokens: input, outputTokens: output, weightedTokens: weighted, unmeasured });
const some: SpendingInfo = {
  days: 30,
  since: '2026-11-12T15:00:00.000Z',
  total: row(7, 120_000, 4_500, 310.25, 1),
  byBot: [{ botId: 'tars', ...row(4, 100_000, 4_000, 300.2) }, { botId: 'gone', ...row(2, 15_000, 400, 10.05, 1) }, { botId: 'case', ...row(1, 5_000, 100, 0) }],
  byModel: [{ model: 'claude/opus', ...row(4, 100_000, 4_000, 300.2) }, { model: 'claude/haiku', ...row(3, 20_000, 500, 10.05, 1) }],
};
const none: SpendingInfo = { days: 30, since: some.since, total: row(0, 0, 0, 0), byBot: [], byModel: [] };

function show(info: SpendingInfo = some, change: Partial<Api> = {}) {
  const api = { getSpending: vi.fn(async (days: number | null) => ({ ...info, days })), ...change };
  render(<Spending api={api as unknown as Api} bots={bots} />);
  return api;
}
const cells = (rowEl: HTMLElement) => within(rowEl).getAllByRole('cell').map((cell) => cell.textContent);

describe('Settings: Spending', () => {
  test('opens on the last 30 days, one line per bot, most spent first', async () => {
    const api = show();
    const table = await screen.findByRole('table', { name: ts.byBot });
    expect(api.getSpending).toHaveBeenCalledWith(30);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => within(r).getByRole('rowheader').textContent)).toEqual(['Tars', `gone ${ts.deleted}`, 'Case', ts.total]);
    expect(cells(rows[0]!)).toEqual(['4', '104,000', '300.2']);
    expect(cells(rows[3]!)).toEqual(['7', '124,500', '310.3']);
  });

  test('a bot whose only model is not in the table has a dash for the weighed cost, not a zero', async () => {
    show({ ...some, byBot: [{ botId: 'case', ...row(1, 5_000, 100, 0, 1) }] });
    const table = await screen.findByRole('table', { name: ts.byBot });
    expect(cells(within(table).getAllByRole('row')[1]!)).toEqual(['1', '5,100', '—']);
  });

  test('says per model too', async () => {
    show();
    const table = await screen.findByRole('table', { name: ts.byModel });
    expect(within(table).getAllByRole('rowheader').map((h) => h.textContent)).toEqual(['claude/opus', 'claude/haiku']);
  });

  test('choosing another period asks again', async () => {
    const api = show();
    await screen.findByRole('table', { name: ts.byBot });
    fireEvent.change(screen.getByLabelText(ts.period), { target: { value: '7' } });
    await waitFor(() => expect(api.getSpending).toHaveBeenLastCalledWith(7));
    fireEvent.change(screen.getByLabelText(ts.period), { target: { value: 'all' } });
    await waitFor(() => expect(api.getSpending).toHaveBeenLastCalledWith(null));
  });

  test('says it is not money, and how many turns have no measure', async () => {
    show();
    await screen.findByRole('table', { name: ts.byBot });
    expect(screen.getByText(ts.notMoney)).toBeTruthy();
    expect(screen.getByText(ts.unmeasured(1))).toBeTruthy();
  });

  test('with every turn measured, the unmeasured note is not there', async () => {
    show({ ...some, total: row(7, 1, 1, 1, 0) });
    await screen.findByRole('table', { name: ts.byBot });
    expect(screen.queryByText(/no measure/)).toBeNull();
  });

  test('nothing in the period is said in words, with no table', async () => {
    show(none);
    expect(await screen.findByText(ts.nothing)).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  test('an answer that arrives late for a period no longer chosen is dropped', async () => {
    let release: (info: SpendingInfo) => void = () => {};
    const slow = new Promise<SpendingInfo>((resolve) => (release = resolve));
    const getSpending = vi.fn((days: number | null) => (days === 30 ? slow : Promise.resolve({ ...none, days })));
    show(some, { getSpending: getSpending as never });
    fireEvent.change(screen.getByLabelText(ts.period), { target: { value: '7' } });
    expect(await screen.findByText(ts.nothing)).toBeTruthy();
    release(some);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole('table')).toBeNull();
  });

  test('a failure is said', async () => {
    show(some, { getSpending: vi.fn(async () => Promise.reject(new ApiError('network', 0))) });
    expect(await screen.findByRole('alert')).toBeTruthy();
  });
});
