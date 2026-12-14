// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { BotConfig } from '../../src/harness/harness.ts';
import { ApiError, type Api, type McpServerInfo } from '../../web/src/api.ts';
import { envFromRows, parseArgs } from '../../web/src/components/settings/ConnectorAdd.tsx';
import { botWithConnector } from '../../web/src/components/settings/bots.ts';
import { Settings, type AddMcpServer } from '../../web/src/components/settings/Settings.tsx';
import { en } from '../../web/src/i18n/en.ts';

afterEach(cleanup);

const ts = en.settings;
const tc = ts.connectors;
const ta = tc.adding;
const notes: McpServerInfo = { name: 'notes', description: { pt: 'Notas', en: 'Sample notes' }, builtIn: true };
const files: McpServerInfo = { name: 'files', description: { pt: 'Meus arquivos', en: 'My files' }, builtIn: false, command: '/usr/local/bin/files-mcp', args: ['--root', '/Users/me'], envNames: ['MODE'] };
const mine: McpServerInfo = { name: 'mine', description: { pt: 'mine', en: 'mine' }, builtIn: false, command: 'npx', args: [], envNames: [] };

const bot = (id: string, name: string, mcpServers: string[] = [], sensitiveTools: string[] = []): BotConfig =>
  ({ id, name, engine: 'claude', model: 'auto', instructions: `I am ${name}`, mcpServers, internalTools: ['delegate'], sensitiveTools, allowedEngines: ['claude'] }) as BotConfig;
const tars = bot('tars', 'Tars', ['notes', 'files'], ['files__write_file', 'notes__read_note']);
const writer = bot('writer', 'Writer');

function show(options: { servers?: McpServerInfo[]; canAdd?: boolean; add?: AddMcpServer | null; change?: Partial<Api>; bots?: BotConfig[] } = {}) {
  let servers = options.servers ?? [notes, files];
  const api = {
    listMcpCatalog: vi.fn(async () => ({ servers, canAdd: options.canAdd ?? true })),
    listConnectorTools: vi.fn(async () => [{ name: 'list_notes', description: '' }, { name: 'read_note', description: '' }]),
    deleteMcpServer: vi.fn(async (name: string) => {
      servers = servers.filter((server) => server.name !== name);
    }),
    updateBot: vi.fn(async (_id: string, input: unknown) => input as BotConfig),
    ...options.change,
  };
  const add = options.add === undefined ? vi.fn<AddMcpServer>(async () => ({ ok: false, error: 'cancelled' })) : options.add;
  const onClose = vi.fn();
  const onBotsChanged = vi.fn();
  render(<Settings api={api as unknown as Api} addMcpServer={add} bots={options.bots ?? [tars, writer]} onBotsChanged={onBotsChanged} onClose={onClose} />);
  return { api, add, onClose, onBotsChanged, setServers: (next: McpServerInfo[]) => (servers = next) };
}
const row = async (name: string) => (await screen.findByText(name, { selector: '.connector-name' })).closest('li')!;
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
const openAdd = async () => {
  await row('notes');
  fireEvent.click(screen.getByRole('button', { name: `+ ${tc.add}` }));
};
const go = () => screen.getByRole('button', { name: ta.continue }) as HTMLButtonElement;
const mode = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('the small pieces', () => {
  test('one argument per line; empty lines are dropped, nothing else is touched', () => {
    expect(parseArgs('--root\n/Users/me/My Docs\n\n  spaced  \n')).toEqual(['--root', '/Users/me/My Docs', '  spaced  ']);
    expect(parseArgs('')).toEqual([]);
  });

  test('variable rows: empty rows are ignored; a value with no name or a repeated name is refused', () => {
    expect(envFromRows([{ name: 'A', value: '1' }, { name: '', value: '' }, { name: 'B', value: '' }])).toEqual({ A: '1', B: '' });
    expect(envFromRows([{ name: '', value: 'x' }])).toBeNull();
    expect(envFromRows([{ name: 'A', value: '1' }, { name: 'A', value: '2' }])).toBeNull();
  });

  test('turning a connector on keeps the rest of the bot as it is', () => {
    expect(botWithConnector(writer, 'files', true, ['notes', 'files'])).toEqual({ name: 'Writer', instructions: 'I am Writer', model: 'auto', mcpServers: ['files'], internalTools: ['delegate'], sensitiveTools: [], allowedEngines: ['claude'] });
  });

  test('turning one off drops its "ask first" marks, and a connector the catalog lost goes too', () => {
    const input = botWithConnector(bot('b', 'B', ['gone', 'notes', 'files'], ['files__write_file', 'notes__read_note', 'gone__x']), 'files', false, ['notes', 'files']);
    expect(input.mcpServers).toEqual(['notes']);
    expect(input.sensitiveTools).toEqual(['notes__read_note']);
  });
});

describe('Settings: the frame', () => {
  test('opens on connectors; the other section is one click away', async () => {
    show();
    await row('notes');
    const nav = screen.getByRole('navigation', { name: ts.sections });
    expect(within(nav).getByRole('button', { name: ts.sectionNames.connectors }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(within(nav).getByRole('button', { name: ts.sectionNames.about }));
    expect(screen.getByText(ts.about.lead)).toBeTruthy();
    expect(screen.queryByText('notes', { selector: '.connector-name' })).toBeNull();
  });

  test('the Schedule section comes right after connectors', async () => {
    show({ change: { listSchedules: vi.fn(async () => ({ schedules: [], today: { started: 0, cap: 48 } })), listThreads: vi.fn(async () => []) } });
    await row('notes');
    const nav = screen.getByRole('navigation', { name: ts.sections });
    const names = within(nav).getAllByRole('button').map((button) => button.textContent);
    expect(names.slice(0, 3)).toEqual([ts.sectionNames.connectors, ts.sectionNames.schedules, ts.sectionNames.engines]);
    fireEvent.click(within(nav).getByRole('button', { name: ts.sectionNames.schedules }));
    expect(await screen.findByText(ts.schedules.empty)).toBeTruthy();
  });

  test('Close goes back', async () => {
    const { onClose } = show();
    await row('notes');
    fireEvent.click(screen.getByRole('button', { name: ts.close }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe('Settings: the list of connectors', () => {
  test('a built-in connector is marked; an added one shows its command and the names of its variables', async () => {
    show();
    const builtIn = await row('notes');
    expect(within(builtIn).getByText(`Sample notes ${tc.builtIn}`)).toBeTruthy();
    expect(within(builtIn).queryByRole('button', { name: tc.removeOf('notes') })).toBeNull();
    const added = await row('files');
    expect(within(added).getByText('/usr/local/bin/files-mcp --root /Users/me')).toBeTruthy();
    expect(within(added).getByText(tc.envNames('MODE'))).toBeTruthy();
  });

  test('each connector is checked on opening, with no click: state, tools and who uses it', async () => {
    const { api } = show();
    const added = await row('files');
    expect(await within(added).findByText(`${tc.working(2)} · ${tc.usedBy('Tars')}`)).toBeTruthy();
    expect(within(added).getByText(tc.tools('list_notes, read_note'))).toBeTruthy();
    expect(api.listConnectorTools).toHaveBeenCalledTimes(2);
  });

  test('a connector that does not answer says so with a hint; Test tries again', async () => {
    const listConnectorTools = vi.fn(async (name: string) => (name === 'files' ? Promise.reject(new ApiError('connector_unavailable', 502)) : []));
    show({ change: { listConnectorTools: listConnectorTools as never } });
    const added = await row('files');
    expect(await within(added).findByText(`${en.errors.connector_unavailable} ${tc.failedHint}`)).toBeTruthy();
    expect(await within(await row('notes')).findByText(`${tc.working(0)} · ${tc.usedBy('Tars')}`)).toBeTruthy();
    fireEvent.click(within(added).getByRole('button', { name: tc.testOf('files') }));
    await waitFor(() => expect(listConnectorTools.mock.calls.filter(([name]) => name === 'files')).toHaveLength(2));
  });

  test('Bots… turns the connector on and off in several bots at once', async () => {
    const { api, onBotsChanged } = show();
    const added = await row('files');
    fireEvent.click(within(added).getByRole('button', { name: tc.botsOf('files') }));
    const picker = within(added).getByRole('group', { name: tc.pickBots('files') });
    expect(within(picker).getByRole('button', { name: 'Tars' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(picker).getByRole('button', { name: 'Tars' }));
    fireEvent.click(within(picker).getByRole('button', { name: 'Writer' }));
    fireEvent.click(within(added).getByRole('button', { name: en.editor.save }));
    expect(await within(added).findByText(tc.botsSaved)).toBeTruthy();
    expect(api.updateBot).toHaveBeenCalledTimes(2);
    expect(api.updateBot).toHaveBeenCalledWith('tars', expect.objectContaining({ mcpServers: ['notes'], sensitiveTools: ['notes__read_note'] }));
    expect(api.updateBot).toHaveBeenCalledWith('writer', expect.objectContaining({ mcpServers: ['files'] }));
    expect(onBotsChanged).toHaveBeenCalled();
  });

  test('a bot that could not be changed is named', async () => {
    show({ change: { updateBot: vi.fn(async () => Promise.reject(new ApiError('bot_busy', 409))) as never } });
    const added = await row('files');
    fireEvent.click(within(added).getByRole('button', { name: tc.botsOf('files') }));
    fireEvent.click(within(added).getByRole('button', { name: 'Writer' }));
    fireEvent.click(within(added).getByRole('button', { name: en.editor.save }));
    expect(await within(added).findByText(tc.botsFailed('Writer'))).toBeTruthy();
  });

  test('removing asks first, then removes and reads the list again', async () => {
    const { api, onBotsChanged } = show();
    const added = await row('files');
    fireEvent.click(within(added).getByRole('button', { name: tc.removeOf('files') }));
    expect(api.deleteMcpServer).not.toHaveBeenCalled();
    expect(within(added).getByText(tc.confirmRemove('files'))).toBeTruthy();
    fireEvent.click(within(added).getByRole('button', { name: en.editor.confirmYes }));
    await waitFor(() => expect(screen.queryByText('files', { selector: '.connector-name' })).toBeNull());
    expect(api.deleteMcpServer).toHaveBeenCalledWith('files');
    expect(onBotsChanged).toHaveBeenCalled();
  });

  test('the list that cannot be read shows an error', async () => {
    show({ change: { listMcpCatalog: vi.fn(async () => Promise.reject(new ApiError('network', 0))) } });
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  test.each([['outside the app', null, true], ['with a core that takes no additions', undefined, false]])('%s adding is off, and the screen says why', async (_label, add, canAdd) => {
    show({ add: add as never, canAdd });
    await row('notes');
    expect(screen.getByText(tc.appOnly)).toBeTruthy();
    expect((screen.getByRole('button', { name: `+ ${tc.add}` }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('Settings: adding a connector', () => {
  test('a pasted command line is split, shown as understood, and names the connector', async () => {
    const { add } = show();
    await openAdd();
    expect(screen.getByText(ta.stepNames[0]).closest('li')!.getAttribute('aria-current')).toBe('step');
    expect(go().disabled).toBe(true);
    type(ta.line, 'KEY=abc npx -y @scope/server-files "/Users/me/My Docs"');
    const preview = screen.getByLabelText(ta.understood);
    expect(within(preview).getByText('npx')).toBeTruthy();
    expect(within(preview).getByText('/Users/me/My Docs')).toBeTruthy();
    expect(field(ta.name).value).toBe('server-files');
    expect(field(ta.envName(1)).value).toBe('KEY');
    expect(field(ta.envValue(1)).value).toBe('abc');
    type(ta.description, 'My files');
    fireEvent.click(go());
    await waitFor(() => expect(add).toHaveBeenCalledTimes(1));
    expect(add).toHaveBeenCalledWith({ name: 'server-files', description: 'My files', command: 'npx', args: ['-y', '@scope/server-files', '/Users/me/My Docs'], env: { KEY: 'abc' } }, 'en');
  });

  test('a suggested name that is taken gets a number; a name the person typed is kept', async () => {
    show();
    await openAdd();
    type(ta.line, 'uvx files');
    expect(field(ta.name).value).toBe('files-2');
    type(ta.name, 'my-own');
    type(ta.line, 'uvx other');
    expect(field(ta.name).value).toBe('my-own');
  });

  test('a line a shell would rewrite is refused with the reason, and cannot go on', async () => {
    show();
    await openAdd();
    type(ta.line, 'npx server ~/Docs');
    expect(screen.getByText(ta.lineErrors.shell)).toBeTruthy();
    expect(go().disabled).toBe(true);
  });

  test('a pasted mcpServers block is read; with several servers the person picks one', async () => {
    const { add } = show();
    await openAdd();
    mode(ta.modes.json);
    type(ta.json, JSON.stringify({ mcpServers: { first: { command: 'uvx', args: ['a'] }, second: { command: 'node', args: ['/x/s.mjs'], env: { MODE: 'ro' } } } }));
    expect(field(ta.name).value).toBe('first');
    fireEvent.change(screen.getByLabelText(ta.pickServer(2)), { target: { value: '1' } });
    expect(field(ta.name).value).toBe('second');
    fireEvent.click(go());
    await waitFor(() => expect(add).toHaveBeenCalledWith({ name: 'second', description: '', command: 'node', args: ['/x/s.mjs'], env: { MODE: 'ro' } }, 'en'));
  });

  test('a remote server in the JSON is refused with the reason', async () => {
    show();
    await openAdd();
    mode(ta.modes.json);
    type(ta.json, '{"mcpServers":{"r":{"url":"https://x/mcp"}}}');
    expect(screen.getByText(ta.jsonErrors.remote)).toBeTruthy();
    expect(go().disabled).toBe(true);
  });

  test('field by field hands over exactly what was typed', async () => {
    const { add } = show();
    await openAdd();
    mode(ta.modes.fields);
    type(ta.command, 'npx');
    type(ta.args, '-y\n@scope/server\n/Users/me/My Docs');
    type(ta.name, 'mine');
    fireEvent.click(screen.getByRole('button', { name: `+ ${ta.envAdd}` }));
    type(ta.envName(1), 'MODE');
    type(ta.envValue(1), 'read');
    fireEvent.click(go());
    await waitFor(() => expect(add).toHaveBeenCalledWith({ name: 'mine', description: '', command: 'npx', args: ['-y', '@scope/server', '/Users/me/My Docs'], env: { MODE: 'read' } }, 'en'));
  });

  test('a value with no name is refused here, before the shell is asked', async () => {
    const { add } = show();
    await openAdd();
    type(ta.line, 'uvx x');
    fireEvent.click(screen.getByRole('button', { name: `+ ${ta.envAdd}` }));
    type(ta.envValue(1), 'orphan');
    fireEvent.click(go());
    expect(await screen.findByText(ta.fieldErrors.env)).toBeTruthy();
    expect(add).not.toHaveBeenCalled();
  });

  test('while the box is open the screen says to look at it', async () => {
    let answer: (result: { ok: false; error: string }) => void = () => {};
    show({ add: vi.fn<AddMcpServer>(() => new Promise((resolve) => (answer = resolve))) });
    await openAdd();
    type(ta.line, 'uvx x');
    fireEvent.click(go());
    expect(await screen.findByText(ta.waitingBox)).toBeTruthy();
    expect(screen.getByText(ta.stepNames[1]).closest('li')!.getAttribute('aria-current')).toBe('step');
    expect(go().disabled).toBe(true);
    answer({ ok: false, error: 'cancelled' });
    expect(await screen.findByText(ta.cancelledInBox)).toBeTruthy();
    expect(field(ta.line).value).toBe('uvx x');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a field the core refused is marked', async () => {
    show({ add: vi.fn<AddMcpServer>(async () => ({ ok: false, error: 'invalid_mcp_server', field: 'name' })) });
    await openAdd();
    type(ta.line, 'uvx x');
    fireEvent.click(go());
    expect(await screen.findByText(ta.fieldErrors.name)).toBeTruthy();
    expect(field(ta.name).getAttribute('aria-invalid')).toBe('true');
  });

  test.each([['busy', en.errors.busy], ['mcp_server_limit', en.errors.mcp_server_limit], ['whatever', en.errors.generic]])('error %s is said', async (code, text) => {
    show({ add: vi.fn<AddMcpServer>(async () => ({ ok: false, error: code })) });
    await openAdd();
    type(ta.line, 'uvx x');
    fireEvent.click(go());
    expect(await screen.findByText(text)).toBeTruthy();
  });

  test('after yes: it is checked at once, the bots are chosen, and the list comes back with it', async () => {
    const view = show({ servers: [notes] });
    (view.add as ReturnType<typeof vi.fn<AddMcpServer>>).mockImplementation(async () => {
      view.setServers([notes, mine]);
      return { ok: true, server: mine };
    });
    await openAdd();
    type(ta.line, 'npx');
    type(ta.name, 'mine');
    fireEvent.click(go());
    expect(await screen.findByText(ta.addedWorking('mine', 2))).toBeTruthy();
    expect(screen.getByText(ta.stepNames[2]).closest('li')!.getAttribute('aria-current')).toBe('step');
    fireEvent.click(within(screen.getByRole('group', { name: ta.whichBots })).getByRole('button', { name: 'Writer' }));
    fireEvent.click(screen.getByRole('button', { name: ta.finish }));
    expect(await row('mine')).toBeTruthy();
    expect(view.api.updateBot).toHaveBeenCalledTimes(1);
    expect(view.api.updateBot).toHaveBeenCalledWith('writer', expect.objectContaining({ mcpServers: ['mine'] }));
    expect(view.onBotsChanged).toHaveBeenCalled();
  });

  test('added but not answering: said plainly, and finishing with no bot changes no bot', async () => {
    const view = show({ servers: [notes], add: vi.fn<AddMcpServer>(async () => ({ ok: true, server: mine })), change: { listConnectorTools: vi.fn(async (name: string) => (name === 'mine' ? Promise.reject(new ApiError('connector_unavailable', 502)) : [])) as never } });
    await openAdd();
    type(ta.line, 'npx');
    fireEvent.click(go());
    expect(await screen.findByText(ta.addedNotAnswering('mine'))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ta.finish }));
    await row('notes');
    expect(view.api.updateBot).not.toHaveBeenCalled();
  });

  test('Cancel goes back to the list and asks nothing', async () => {
    const { add } = show();
    await openAdd();
    fireEvent.click(screen.getByRole('button', { name: en.editor.cancel }));
    expect(await row('files')).toBeTruthy();
    expect(add).not.toHaveBeenCalled();
  });
});
