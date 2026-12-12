// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ApiError, type Api, type McpServerInfo } from '../../web/src/api.ts';
import { parseArgs, parseEnv, Settings, type AddMcpServer } from '../../web/src/components/Settings.tsx';
import { en } from '../../web/src/i18n/en.ts';

afterEach(cleanup);

const ts = en.settings;
const notes: McpServerInfo = { name: 'notes', description: { pt: 'Notas', en: 'Sample notes' }, builtIn: true };
const files: McpServerInfo = { name: 'files', description: { pt: 'Meus arquivos', en: 'My files' }, builtIn: false, command: '/usr/local/bin/files-mcp', args: ['--root', '/Users/me'], envNames: ['MODE'] };

function show(options: { servers?: McpServerInfo[]; canAdd?: boolean; add?: AddMcpServer | null; change?: Partial<Api> } = {}) {
  let servers = options.servers ?? [notes, files];
  const api = {
    listMcpCatalog: vi.fn(async () => ({ servers, canAdd: options.canAdd ?? true })),
    listConnectorTools: vi.fn(async () => [{ name: 'list_notes', description: '' }, { name: 'read_note', description: '' }]),
    deleteMcpServer: vi.fn(async (name: string) => {
      servers = servers.filter((server) => server.name !== name);
    }),
    ...options.change,
  };
  const add = options.add === undefined ? vi.fn<AddMcpServer>(async () => ({ ok: false, error: 'cancelled' })) : options.add;
  const onClose = vi.fn();
  render(<Settings api={api as unknown as Api} addMcpServer={add} onClose={onClose} />);
  return { api, add, onClose, setServers: (next: McpServerInfo[]) => (servers = next) };
}
const row = async (name: string) => (await screen.findByText(name, { selector: '.connector-name' })).closest('li')!;
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const addButton = () => screen.getByRole('button', { name: ts.add }) as HTMLButtonElement;
function fill(values: { name?: string; command?: string; args?: string; env?: string; description?: string }) {
  if (values.name !== undefined) fireEvent.change(field(ts.name), { target: { value: values.name } });
  if (values.description !== undefined) fireEvent.change(field(ts.description), { target: { value: values.description } });
  if (values.command !== undefined) fireEvent.change(field(ts.command), { target: { value: values.command } });
  if (values.args !== undefined) fireEvent.change(field(ts.args), { target: { value: values.args } });
  if (values.env !== undefined) fireEvent.change(field(ts.env), { target: { value: values.env } });
}

describe('parsing the form', () => {
  test('one argument per line; empty lines are dropped, nothing else is touched', () => {
    expect(parseArgs('--root\n/Users/me/My Docs\n\n  spaced  \n')).toEqual(['--root', '/Users/me/My Docs', '  spaced  ']);
    expect(parseArgs('')).toEqual([]);
  });

  test('one variable per line, split at the first equals sign', () => {
    expect(parseEnv('MODE=read\nURL=http://x/?a=b\n\nEMPTY=')).toEqual({ MODE: 'read', URL: 'http://x/?a=b', EMPTY: '' });
    expect(parseEnv('')).toEqual({});
  });

  test('a line with no equals sign or no name is not a variable', () => {
    expect(parseEnv('JUSTANAME')).toBeNull();
    expect(parseEnv('=value')).toBeNull();
    expect(parseEnv('A=1\nA=2')).toBeNull();
  });
});

describe('Settings: the list of connectors', () => {
  test('a built-in connector is marked; an added one shows its command, arguments and the names of its variables', async () => {
    show();
    const builtIn = await row('notes');
    expect(within(builtIn).getByText(ts.builtIn)).toBeTruthy();
    expect(within(builtIn).getByText('Sample notes')).toBeTruthy();
    expect(within(builtIn).queryByRole('button', { name: ts.remove })).toBeNull();
    const added = await row('files');
    expect(within(added).getByText('/usr/local/bin/files-mcp --root /Users/me')).toBeTruthy();
    expect(within(added).getByText(ts.envNames('MODE'))).toBeTruthy();
  });

  test('Test starts the connector and names its tools', async () => {
    const { api } = show();
    fireEvent.click(within(await row('files')).getByRole('button', { name: ts.test }));
    expect(await screen.findByText(ts.tools('list_notes, read_note'))).toBeTruthy();
    expect(api.listConnectorTools).toHaveBeenCalledWith('files');
  });

  test('a connector that does not answer says so, and the screen goes on', async () => {
    show({ change: { listConnectorTools: vi.fn(async () => Promise.reject(new ApiError('connector_unavailable', 502))) } });
    fireEvent.click(within(await row('files')).getByRole('button', { name: ts.test }));
    expect(await screen.findByText(en.errors.connector_unavailable)).toBeTruthy();
    expect(within(await row('notes')).getByRole('button', { name: ts.test })).toBeTruthy();
  });

  test('removing asks first, then removes and reads the list again', async () => {
    const { api } = show();
    const added = await row('files');
    fireEvent.click(within(added).getByRole('button', { name: ts.remove }));
    expect(api.deleteMcpServer).not.toHaveBeenCalled();
    expect(within(added).getByText(ts.confirmRemove('files'))).toBeTruthy();
    fireEvent.click(within(added).getByRole('button', { name: en.editor.confirmYes }));
    await waitFor(() => expect(screen.queryByText('files', { selector: '.connector-name' })).toBeNull());
    expect(api.deleteMcpServer).toHaveBeenCalledWith('files');
  });

  test('the list that cannot be read shows an error', async () => {
    show({ change: { listMcpCatalog: vi.fn(async () => Promise.reject(new ApiError('network', 0))) } });
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  test('Close goes back', async () => {
    const { onClose } = show();
    await row('notes');
    fireEvent.click(screen.getByRole('button', { name: ts.close }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe('Settings: adding a connector', () => {
  test('the form is handed to the shell exactly as typed, with the language of the window', async () => {
    const add = vi.fn<AddMcpServer>(async () => ({ ok: false, error: 'cancelled' }));
    show({ add });
    await row('notes');
    fill({ name: 'mine', description: 'Mine', command: 'npx', args: '-y\n@scope/server\n/Users/me/My Docs', env: 'MODE=read' });
    fireEvent.click(addButton());
    await waitFor(() => expect(add).toHaveBeenCalledTimes(1));
    expect(add).toHaveBeenCalledWith({ name: 'mine', description: 'Mine', command: 'npx', args: ['-y', '@scope/server', '/Users/me/My Docs'], env: { MODE: 'read' } }, 'en');
  });

  test('when the person says yes, the list is read again, the form is cleared and the screen says it was added', async () => {
    const mine: McpServerInfo = { name: 'mine', description: { pt: 'mine', en: 'mine' }, builtIn: false, command: 'npx', args: [], envNames: [] };
    const view = show({ servers: [notes] });
    const add = view.add as ReturnType<typeof vi.fn<AddMcpServer>>;
    add.mockImplementation(async () => {
      view.setServers([notes, mine]);
      return { ok: true, server: mine };
    });
    await row('notes');
    fill({ name: 'mine', command: 'npx' });
    fireEvent.click(addButton());
    expect(await row('mine')).toBeTruthy();
    expect(screen.getByText(ts.added('mine'))).toBeTruthy();
    expect(field(ts.name).value).toBe('');
    expect(field(ts.command).value).toBe('');
  });

  test('when the person cancels, nothing is said and the form stays as it was', async () => {
    show();
    await row('notes');
    fill({ name: 'mine', command: 'npx' });
    fireEvent.click(addButton());
    await waitFor(() => expect(addButton().disabled).toBe(false));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(field(ts.name).value).toBe('mine');
  });

  test('a field the core refused is marked', async () => {
    show({ add: vi.fn<AddMcpServer>(async () => ({ ok: false, error: 'invalid_mcp_server', field: 'name' })) });
    await row('notes');
    fill({ name: 'notes', command: 'npx' });
    fireEvent.click(addButton());
    expect(await screen.findByText(ts.fieldErrors.name)).toBeTruthy();
    expect(field(ts.name).getAttribute('aria-invalid')).toBe('true');
  });

  test('a variable line that is not NAME=value is refused here, before the shell is asked', async () => {
    const { add } = show();
    await row('notes');
    fill({ name: 'mine', command: 'npx', env: 'NOEQUALS' });
    fireEvent.click(addButton());
    expect(await screen.findByText(ts.fieldErrors.env)).toBeTruthy();
    expect(add).not.toHaveBeenCalled();
  });

  test.each([['busy', en.errors.busy], ['mcp_server_limit', en.errors.mcp_server_limit], ['whatever', en.errors.generic]])('error %s is said', async (code, text) => {
    show({ add: vi.fn<AddMcpServer>(async () => ({ ok: false, error: code })) });
    await row('notes');
    fill({ name: 'mine', command: 'npx' });
    fireEvent.click(addButton());
    expect(await screen.findByText(text)).toBeTruthy();
  });

  test('name and command are needed before asking', async () => {
    show();
    await row('notes');
    expect(addButton().disabled).toBe(true);
    fill({ name: 'mine' });
    expect(addButton().disabled).toBe(true);
    fill({ command: 'npx' });
    expect(addButton().disabled).toBe(false);
  });

  test.each([['outside the app', null, true], ['with a core that takes no additions', undefined, false]])('%s the form says adding is not possible', async (_label, add, canAdd) => {
    show({ add: add as never, canAdd });
    await row('notes');
    expect(screen.getByText(ts.appOnly)).toBeTruthy();
    fill({ name: 'mine', command: 'npx' });
    expect(addButton().disabled).toBe(true);
  });
});
