// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { BotConfig } from '../../src/harness/harness.ts';
import { ApiError, type Api, type EngineInfo, type ModelTable } from '../../web/src/api.ts';
import { Engines } from '../../web/src/components/settings/Engines.tsx';
import { Settings } from '../../web/src/components/settings/Settings.tsx';
import { en } from '../../web/src/i18n/en.ts';

afterEach(cleanup);

const te = en.settings.engines;
const ready: EngineInfo = { id: 'claude', installed: true, loggedIn: true, models: ['haiku', 'fable'], version: '2.1.0 (Claude Code)' };
const loggedOut: EngineInfo = { ...ready, loggedIn: false };
const absent: EngineInfo = { id: 'claude', installed: false, loggedIn: false, models: [] };
const fake: EngineInfo = { id: 'fake', installed: true, loggedIn: true, models: ['fast'] };
const scores = { chat: 1, code: 1, research: 1, writing: 1, review: 1 };
const table = { minScore: {}, models: [{ model: 'claude/haiku', costWeight: 1, scores }, { model: 'claude/fable', costWeight: 9, scores }, { model: 'other/x', costWeight: 2, scores }] } as unknown as ModelTable;
const bot = (id: string, model: string, allowedEngines: string[] = []): BotConfig => ({ id, name: id, model, instructions: '', mcpServers: [], internalTools: [], sensitiveTools: [], allowedEngines }) as BotConfig;

function show(engines: EngineInfo[] | (() => Promise<EngineInfo[]>), change: Partial<Api> = {}, bots = [bot('a', 'claude/haiku'), bot('b', 'auto', ['claude', 'fake']), bot('c', 'fake/fast'), bot('d', 'auto', ['fake']), bot('e', 'auto', [])]) {
  const api = {
    listEngines: vi.fn(typeof engines === 'function' ? engines : async () => engines),
    listModels: vi.fn(async () => table),
    modelsFile: vi.fn(async () => '/Users/me/.trama/models.yaml'),
    ...change,
  };
  render(<Engines api={api as unknown as Api} bots={bots} />);
  return api;
}
const row = async (name: string) => (await screen.findByText(name, { selector: '.engine-name' })).closest('li')!;

describe('Settings: AI', () => {
  // Counted: fixed on a claude model, automatic allowing claude, automatic with no list (any engine).
  test('an engine that is ready says so, with its version and how many bots use it', async () => {
    show([ready]);
    const claude = await row('Claude Code');
    expect(within(claude).getByText(`${te.ready} · ${te.botCount(3)}`)).toBeTruthy();
    expect(within(claude).getByText('2.1.0 (Claude Code)')).toBeTruthy();
    expect(within(claude).getByText(te.switchAccount)).toBeTruthy();
    expect(within(claude).getByRole('status').getAttribute('data-state')).toBe('ok');
  });

  test('installed but logged out: says how to log in with the subscription', async () => {
    show([loggedOut]);
    const claude = await row('Claude Code');
    expect(within(claude).getByText(te.needsLogin)).toBeTruthy();
    expect(within(claude).getByText(te.howToLogin)).toBeTruthy();
    expect(within(claude).getByRole('status').getAttribute('data-state')).toBe('failed');
  });

  test('not installed: says how to install, with a link that opens outside the app', async () => {
    show([absent]);
    const claude = await row('Claude Code');
    expect(within(claude).getByText(te.notInstalled)).toBeTruthy();
    const link = within(claude).getByRole('link', { name: te.installLink }) as HTMLAnchorElement;
    expect(link.href).toBe('https://claude.com/claude-code');
    expect(link.target).toBe('_blank');
    expect(link.rel).toContain('noopener');
  });

  test('the test engine is not shown, and no key is ever asked for', async () => {
    show([ready, fake]);
    await row('Claude Code');
    expect(screen.queryByText('fake', { selector: '.engine-name' })).toBeNull();
    expect(screen.getByText(te.noKey)).toBeTruthy();
    expect(document.querySelector('input')).toBeNull();
  });

  test('Check again asks every engine anew and shows the new state', async () => {
    let now = loggedOut;
    const api = show(async () => [now]);
    await row('Claude Code');
    expect(api.listEngines).toHaveBeenCalledWith(false);
    now = ready;
    fireEvent.click(screen.getByRole('button', { name: te.checkAgain }));
    expect(await screen.findByText(`${te.ready} · ${te.botCount(3)}`)).toBeTruthy();
    expect(api.listEngines).toHaveBeenLastCalledWith(true);
    expect(screen.getByText(te.checkedNow)).toBeTruthy();
  });

  test('a check that fails says so and keeps what was on screen', async () => {
    let fail = false;
    show(async () => (fail ? Promise.reject(new ApiError('network', 0)) : [ready]));
    await row('Claude Code');
    fail = true;
    fireEvent.click(screen.getByRole('button', { name: te.checkAgain }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(await row('Claude Code')).toBeTruthy();
  });

  test('the router part names the models in the table per engine and the file to edit', async () => {
    show([ready]);
    expect(await screen.findByText('/Users/me/.trama/models.yaml')).toBeTruthy();
    expect(screen.getByText(te.tableModels(3))).toBeTruthy();
    expect(screen.getByText('claude/haiku, claude/fable, other/x')).toBeTruthy();
  });

  test('without a table or its file the engines still show', async () => {
    show([ready], { listModels: vi.fn(async () => Promise.reject(new ApiError('not_found', 404))), modelsFile: vi.fn(async () => Promise.reject(new ApiError('not_found', 404))) });
    expect(await row('Claude Code')).toBeTruthy();
    await waitFor(() => expect(screen.getByText(te.tableMissing)).toBeTruthy());
  });

  test('the section is in the settings list', async () => {
    const api = { listEngines: vi.fn(async () => [ready]), listModels: vi.fn(async () => table), modelsFile: vi.fn(async () => '/f'), listMcpCatalog: vi.fn(async () => ({ servers: [], canAdd: false })), listConnectorTools: vi.fn(), deleteMcpServer: vi.fn(), updateBot: vi.fn() };
    render(<Settings api={api as unknown as Api} addMcpServer={null} bots={[]} onBotsChanged={() => {}} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: en.settings.sectionNames.engines }));
    expect(await row('Claude Code')).toBeTruthy();
  });
});
