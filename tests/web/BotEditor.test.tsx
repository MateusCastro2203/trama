// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { BotConfig } from '../../src/harness/harness.ts';
import { ApiError, type Api } from '../../web/src/api.ts';
import { BotEditor } from '../../web/src/components/BotEditor.tsx';
import { en } from '../../web/src/i18n/en.ts';

const engines = [
  { id: 'fake', installed: true, loggedIn: true, models: ['fast', 'careful'] },
  { id: 'claude', installed: true, loggedIn: false, models: ['haiku'] },
  { id: 'other', installed: false, loggedIn: false, models: [] },
];
const servers = [{ name: 'notes', description: { pt: 'Notas de exemplo', en: 'Sample notes' } }];
const existing: BotConfig = { id: 'helper', name: 'Helper', instructions: 'help', model: 'fake/careful', mcpServers: ['notes'], internalTools: [], sensitiveTools: [], allowedEngines: [] };

function fakeApi(overrides: Partial<Api> = {}) {
  const api = {
    listEngines: vi.fn(async () => engines),
    listMcpServers: vi.fn(async () => servers),
    listInternalTools: vi.fn(async () => ['delegate', 'read_thread']),
    listConnectorTools: vi.fn(async () => [
      { name: 'list_notes', description: 'Lists the notes' },
      { name: 'read_note', description: 'Reads one note' },
    ]),
    listModels: vi.fn(async () => ({
      minScore: { low: 50, medium: 70, high: 85 },
      models: [
        { model: 'fake/fast', costWeight: 1, source: 'made up', scores: { conversation: 61, extraction: 62, synthesis: 63, code: 64, reasoning: 65 } },
        { model: 'fake/careful', costWeight: 5, source: 'made up', scores: { conversation: 91, extraction: 92, synthesis: 93, code: 94, reasoning: 95 } },
      ],
    })),
    createBot: vi.fn(async (input) => ({ id: 'new-bot', ...input })),
    updateBot: vi.fn(async (id, input) => ({ id, ...input })),
    deleteBot: vi.fn(async () => {}),
    ...overrides,
  };
  return api as unknown as Api & typeof api;
}

async function open(api: Api, bot: BotConfig | null = null) {
  const handlers = { onSaved: vi.fn(), onDeleted: vi.fn(), onCancel: vi.fn() };
  render(<BotEditor api={api} bot={bot} {...handlers} />);
  await screen.findByLabelText(en.editor.name);
  return handlers;
}

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement & HTMLSelectElement;
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const saveButton = () => screen.getByRole('button', { name: en.editor.save }) as HTMLButtonElement;

// The tests read English labels; jsdom reports en-US.
afterEach(cleanup);

describe('BotEditor', () => {
  test('a new bot starts on the first usable engine and is created with what was typed', async () => {
    const api = fakeApi();
    const handlers = await open(api);
    expect(field(en.editor.engine).value).toBe('fake');
    expect(field(en.editor.model).value).toBe('fast');

    type(en.editor.name, 'Scribe');
    type(en.editor.instructions, 'Write things down.');
    type(en.editor.model, 'careful');
    fireEvent.click(screen.getByRole('checkbox', { name: /^notes/ }));
    click(en.editor.save);

    await waitFor(() => expect(handlers.onSaved).toHaveBeenCalled());
    const created = { name: 'Scribe', instructions: 'Write things down.', model: 'fake/careful', mcpServers: ['notes'], internalTools: [], sensitiveTools: [], allowedEngines: [] };
    expect(api.createBot).toHaveBeenCalledWith(created);
    expect(handlers.onSaved).toHaveBeenCalledWith({ id: 'new-bot', ...created });
  });

  test('an existing bot opens with its values and is updated, not created', async () => {
    const api = fakeApi();
    const handlers = await open(api, existing);
    expect(field(en.editor.name).value).toBe('Helper');
    expect(field(en.editor.engine).value).toBe('fake');
    expect(field(en.editor.model).value).toBe('careful');
    expect((screen.getByRole('checkbox', { name: /^notes/ }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText('Sample notes')).toBeTruthy();

    type(en.editor.name, 'Renamed');
    click(en.editor.save);

    await waitFor(() => expect(handlers.onSaved).toHaveBeenCalled());
    expect(api.updateBot).toHaveBeenCalledWith('helper', {
      name: 'Renamed',
      instructions: 'help',
      model: 'fake/careful',
      mcpServers: ['notes'],
      internalTools: [], sensitiveTools: [], allowedEngines: [],
    });
    expect(api.createBot).not.toHaveBeenCalled();
  });

  test('an engine that is not installed or not logged in cannot be chosen, and says why', async () => {
    await open(fakeApi());
    const options = Array.from(field(en.editor.engine).options);
    expect(options.map((o) => [o.value, o.disabled])).toEqual([['auto', false], ['fake', false], ['claude', true], ['other', true]]);
    expect(options[0]!.textContent).toBe(en.editor.auto);
    expect(options[2]!.textContent).toContain(en.editor.notLoggedIn);
    expect(options[3]!.textContent).toContain(en.editor.notInstalled);
  });

  test('a field the core refuses is marked with its message and nothing typed is lost', async () => {
    const api = fakeApi({ createBot: vi.fn(async () => Promise.reject(new ApiError('invalid_bot', 400, 'name'))) });
    const handlers = await open(api);
    type(en.editor.name, 'Biscoito');
    type(en.editor.instructions, 'keep me');
    click(en.editor.save);

    expect((await screen.findByRole('alert')).textContent).toBe(en.editor.fieldErrors.name);
    expect(field(en.editor.name).getAttribute('aria-invalid')).toBe('true');
    expect(field(en.editor.name).value).toBe('Biscoito');
    expect(field(en.editor.instructions).value).toBe('keep me');
    expect(handlers.onSaved).not.toHaveBeenCalled();
    expect(saveButton().disabled).toBe(false);
  });

  test('a busy bot is reported at the top of the editor', async () => {
    const api = fakeApi({ updateBot: vi.fn(async () => Promise.reject(new ApiError('bot_busy', 409))) });
    await open(api, existing);
    click(en.editor.save);
    expect((await screen.findByRole('alert')).textContent).toBe(en.errors.bot_busy);
  });

  test('Save is off while the name is empty', async () => {
    await open(fakeApi());
    expect(saveButton().disabled).toBe(true);
    type(en.editor.name, '   ');
    expect(saveButton().disabled).toBe(true);
    type(en.editor.name, 'x');
    expect(saveButton().disabled).toBe(false);
  });

  test('a server or engine that no longer exists is shown as unavailable and blocks saving until replaced', async () => {
    const stale: BotConfig = { ...existing, model: 'gone/big', mcpServers: ['vanished'], internalTools: [], sensitiveTools: [], allowedEngines: [] };
    await open(fakeApi(), stale);

    expect(field(en.editor.engine).value).toBe('gone');
    expect(field(en.editor.engine).selectedOptions[0]!.textContent).toContain(en.editor.unavailable);
    const vanished = screen.getByRole('checkbox', { name: /vanished/ }) as HTMLInputElement;
    expect(vanished.checked).toBe(true);
    expect(saveButton().disabled).toBe(true);

    type(en.editor.engine, 'fake');
    expect(field(en.editor.model).value).toBe('fast');
    expect(saveButton().disabled).toBe(true);
    fireEvent.click(vanished);
    expect(saveButton().disabled).toBe(false);
    expect(screen.queryByRole('checkbox', { name: /vanished/ })).toBeNull();
  });

  test('a bot on an engine that is merely logged out can still be renamed', async () => {
    const api = fakeApi();
    const handlers = await open(api, { ...existing, model: 'claude/haiku', mcpServers: [], internalTools: [], sensitiveTools: [], allowedEngines: [] });
    expect(field(en.editor.engine).value).toBe('claude');
    type(en.editor.name, 'Still mine');
    click(en.editor.save);
    await waitFor(() => expect(handlers.onSaved).toHaveBeenCalled());
    expect(api.updateBot).toHaveBeenCalledWith('helper', expect.objectContaining({ model: 'claude/haiku' }));
  });

  test('Delete asks first, and No backs out', async () => {
    const api = fakeApi();
    const handlers = await open(api, existing);

    click(en.editor.delete);
    expect(api.deleteBot).not.toHaveBeenCalled();
    expect(screen.getByText(en.editor.confirmDelete('Helper'))).toBeTruthy();
    click(en.editor.confirmNo);
    expect(screen.queryByText(en.editor.confirmDelete('Helper'))).toBeNull();

    click(en.editor.delete);
    click(en.editor.confirmYes);
    await waitFor(() => expect(handlers.onDeleted).toHaveBeenCalled());
    expect(api.deleteBot).toHaveBeenCalledWith('helper');
  });

  test('a new bot has no Delete button', async () => {
    await open(fakeApi());
    expect(screen.queryByRole('button', { name: en.editor.delete })).toBeNull();
  });

  test('Cancel changes nothing', async () => {
    const api = fakeApi();
    const handlers = await open(api, existing);
    type(en.editor.name, 'Changed my mind');
    click(en.editor.cancel);
    expect(handlers.onCancel).toHaveBeenCalled();
    expect(api.updateBot).not.toHaveBeenCalled();
    expect(api.createBot).not.toHaveBeenCalled();
  });

  test('when the lists cannot be loaded the editor says so and can be closed', async () => {
    const api = fakeApi({ listEngines: vi.fn(async () => Promise.reject(new ApiError('network', 0))) });
    const handlers = { onSaved: vi.fn(), onDeleted: vi.fn(), onCancel: vi.fn() };
    render(<BotEditor api={api} bot={null} {...handlers} />);
    expect((await screen.findByRole('alert')).textContent).toBe(en.errors.network);
    click(en.editor.cancel);
    expect(handlers.onCancel).toHaveBeenCalled();
  });

  describe('internal tools', () => {
    const box = (name: RegExp) => screen.getByRole('checkbox', { name }) as HTMLInputElement;

    test('each internal tool is a checkbox with an explanation; checked ones are saved', async () => {
      const api = fakeApi();
      const handlers = await open(api);
      expect(screen.getByText(en.editor.internalTools)).toBeTruthy();
      expect(screen.getByText(en.editor.internalToolHints.delegate)).toBeTruthy();
      expect(box(/^delegate/).checked).toBe(false);

      type(en.editor.name, 'Boss');
      fireEvent.click(box(/^delegate/));
      click(en.editor.save);
      await waitFor(() => expect(handlers.onSaved).toHaveBeenCalled());
      expect(api.createBot).toHaveBeenCalledWith(expect.objectContaining({ name: 'Boss', internalTools: ['delegate'], sensitiveTools: [], allowedEngines: [] }));
    });

    test('an existing bot opens with its internal tools checked and can lose one', async () => {
      const api = fakeApi();
      const handlers = await open(api, { ...existing, internalTools: ['delegate', 'read_thread'], sensitiveTools: [], allowedEngines: [] });
      expect(box(/^delegate/).checked).toBe(true);
      expect(box(/^read_thread/).checked).toBe(true);
      fireEvent.click(box(/^read_thread/));
      click(en.editor.save);
      await waitFor(() => expect(handlers.onSaved).toHaveBeenCalled());
      expect(api.updateBot).toHaveBeenCalledWith('helper', expect.objectContaining({ internalTools: ['delegate'], sensitiveTools: [], allowedEngines: [] }));
    });

    test('a refused internal tool is explained next to the boxes', async () => {
      const api = fakeApi({ createBot: vi.fn(async () => Promise.reject(new ApiError('invalid_bot', 400, 'internalTools'))) });
      await open(api);
      type(en.editor.name, 'Boss');
      click(en.editor.save);
      expect(await screen.findByText(en.editor.fieldErrors.internalTools)).toBeTruthy();
    });

    test('a core that offers no internal tools shows no such section', async () => {
      await open(fakeApi({ listInternalTools: vi.fn(async () => []) }));
      expect(screen.queryByText(en.editor.internalTools)).toBeNull();
    });
  });

  describe('tools that ask before running', () => {
    const ask = (tool: string) => screen.getByRole('checkbox', { name: en.editor.askFirst(tool) }) as HTMLInputElement;
    const whole = (server: string) => screen.getByRole('checkbox', { name: en.editor.askFirstAll(server) }) as HTMLInputElement;
    const saved = (api: ReturnType<typeof fakeApi>) => ((api.updateBot as unknown as { mock: { calls: [string, { sensitiveTools: string[] }][] } }).mock.calls[0]!)[1].sensitiveTools;

    test('a tool that always asks shows checked and locked, and is not saved as a mark of the bot', async () => {
      const api = fakeApi({ listConnectorTools: vi.fn(async () => [{ name: 'read_note', description: 'Reads one note' }, { name: 'delete_note', description: 'Deletes one note', alwaysAsks: true }]) });
      const handlers = await open(api, existing);
      await screen.findByText('Deletes one note');
      expect(ask('delete_note').checked).toBe(true);
      expect(ask('delete_note').disabled).toBe(true);
      expect(screen.getByText(en.editor.alwaysAsks)).toBeTruthy();
      expect(ask('read_note').disabled).toBe(false);
      click(en.editor.save);
      await waitFor(() => expect(handlers.onSaved).toHaveBeenCalled());
      expect(saved(api)).toEqual([]);
    });

    test('the tools of a checked connector are listed, each with its own box, and what is checked is saved', async () => {
      const api = fakeApi();
      const handlers = await open(api, existing);
      await screen.findByText('Reads one note');
      expect(api.listConnectorTools).toHaveBeenCalledWith('notes');
      expect(ask('read_note').checked).toBe(false);
      fireEvent.click(ask('read_note'));
      click(en.editor.save);
      await waitFor(() => expect(handlers.onSaved).toHaveBeenCalled());
      expect(saved(api)).toEqual(['notes__read_note']);
    });

    test('a connector that is not checked lists nothing and is not asked for its tools', async () => {
      const api = fakeApi();
      await open(api);
      expect(api.listConnectorTools).not.toHaveBeenCalled();
      expect(screen.queryByText('Reads one note')).toBeNull();
      fireEvent.click(screen.getByRole('checkbox', { name: /^notes/ }));
      await screen.findByText('Reads one note');
    });

    test('an existing bot opens with its marks; the whole connector covers and locks each tool', async () => {
      const api = fakeApi();
      const handlers = await open(api, { ...existing, sensitiveTools: ['notes__read_note'], allowedEngines: [] });
      await screen.findByText('Reads one note');
      expect(ask('read_note').checked).toBe(true);
      expect(ask('list_notes').checked).toBe(false);

      fireEvent.click(whole('notes'));
      expect(ask('list_notes').checked).toBe(true);
      expect(ask('list_notes').disabled).toBe(true);
      click(en.editor.save);
      await waitFor(() => expect(handlers.onSaved).toHaveBeenCalled());
      expect(saved(api)).toEqual(['notes']);
    });

    test('unchecking the connector drops its marks', async () => {
      const api = fakeApi();
      const handlers = await open(api, { ...existing, internalTools: ['delegate'], sensitiveTools: ['notes', 'notes__read_note', 'delegate'], allowedEngines: [] });
      await screen.findByText('Reads one note');
      fireEvent.click(screen.getByRole('checkbox', { name: /^notes/ }));
      click(en.editor.save);
      await waitFor(() => expect(handlers.onSaved).toHaveBeenCalled());
      expect(saved(api)).toEqual(['delegate']);
    });

    test('a checked internal tool has its own box; unchecking the tool drops the mark', async () => {
      const api = fakeApi();
      const handlers = await open(api, { ...existing, mcpServers: [], internalTools: ['delegate'] });
      expect(screen.queryByRole('checkbox', { name: en.editor.askFirst('read_thread') })).toBeNull();
      fireEvent.click(ask('delegate'));
      expect(ask('delegate').checked).toBe(true);
      fireEvent.click(screen.getByRole('checkbox', { name: /^delegate/ }));
      click(en.editor.save);
      await waitFor(() => expect(handlers.onSaved).toHaveBeenCalled());
      expect(saved(api)).toEqual([]);
    });

    test('a connector that cannot list its tools says so and can still be marked as a whole', async () => {
      const api = fakeApi({ listConnectorTools: vi.fn(async () => Promise.reject(new ApiError('connector_unavailable', 502))) });
      const handlers = await open(api, existing);
      expect(await screen.findByText(en.editor.toolsUnavailable)).toBeTruthy();
      fireEvent.click(whole('notes'));
      click(en.editor.save);
      await waitFor(() => expect(handlers.onSaved).toHaveBeenCalled());
      expect(saved(api)).toEqual(['notes']);
    });

    test('a mark on a tool the connector no longer has is shown and can be removed', async () => {
      const api = fakeApi();
      const handlers = await open(api, { ...existing, sensitiveTools: ['notes__old_tool'], allowedEngines: [] });
      await screen.findByText('Reads one note');
      expect(ask('old_tool').checked).toBe(true);
      fireEvent.click(ask('old_tool'));
      click(en.editor.save);
      await waitFor(() => expect(handlers.onSaved).toHaveBeenCalled());
      expect(saved(api)).toEqual([]);
    });

    test('a refusal from the core for this field is shown', async () => {
      const api = fakeApi({ updateBot: vi.fn(async () => Promise.reject(new ApiError('invalid_bot', 400, 'sensitiveTools'))) });
      await open(api, existing);
      click(en.editor.save);
      expect(await screen.findByText(en.editor.fieldErrors.sensitiveTools)).toBeTruthy();
    });
  });
});

describe('BotEditor: automatic model', () => {
  const autoBot: BotConfig = { ...existing, model: 'auto', allowedEngines: ['fake'] };
  const box = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement;

  test('choosing Automatic hides the model, and the bot is saved in auto', async () => {
    const api = fakeApi();
    await open(api);
    type(en.editor.name, 'Chooser');
    type(en.editor.engine, 'auto');
    expect(screen.queryByLabelText(en.editor.model)).toBeNull();
    click(en.editor.save);
    await waitFor(() => expect(api.createBot).toHaveBeenCalledWith(expect.objectContaining({ model: 'auto', allowedEngines: [] })));
  });

  test('an engine with no model in the router table is not offered to the router: it could never be chosen', async () => {
    const claudeOnly = { minScore: { low: 50, medium: 70, high: 85 }, models: [{ model: 'claude/haiku', costWeight: 1, source: 'made up', scores: { conversation: 61, extraction: 62, synthesis: 63, code: 64, reasoning: 65 } }] };
    const api = fakeApi({ listModels: vi.fn(async () => claudeOnly) as never });
    await open(api);
    type(en.editor.engine, 'auto');
    await waitFor(() => expect(screen.getByRole('checkbox', { name: en.editor.allowEngine('claude') })).toBeTruthy());
    expect(screen.queryByRole('checkbox', { name: en.editor.allowEngine('fake') })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: en.editor.allowEngine('other') })).toBeNull();
    // It is still an engine a bot can be fixed on.
    expect([...(screen.getByLabelText(en.editor.engine) as HTMLSelectElement).options].map((o) => o.value)).toContain('fake');
  });

  test('an engine already ticked stays in the list even without a row, so it can be unticked', async () => {
    const claudeOnly = { minScore: { low: 50, medium: 70, high: 85 }, models: [{ model: 'claude/haiku', costWeight: 1, source: 'made up', scores: { conversation: 61, extraction: 62, synthesis: 63, code: 64, reasoning: 65 } }] };
    const api = fakeApi({ listModels: vi.fn(async () => claudeOnly) as never });
    await open(api, autoBot);
    await waitFor(() => expect(screen.getByRole('checkbox', { name: en.editor.allowEngine('claude') })).toBeTruthy());
    expect(box(en.editor.allowEngine('fake')).checked).toBe(true);
  });

  test('while the table has not arrived, every engine is listed', async () => {
    const api = fakeApi({ listModels: vi.fn(() => new Promise(() => {})) as never });
    await open(api);
    type(en.editor.engine, 'auto');
    expect(screen.getByRole('checkbox', { name: en.editor.allowEngine('fake') })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: en.editor.allowEngine('claude') })).toBeTruthy();
  });

  test('the engines the router may use are boxes; ticking one saves it, and an engine that is not usable cannot be ticked', async () => {
    // The table names an engine that is not installed: it is listed, but cannot be ticked.
    const scores = { conversation: 61, extraction: 62, synthesis: 63, code: 64, reasoning: 65 };
    const withOther = { minScore: { low: 50, medium: 70, high: 85 }, models: [{ model: 'fake/fast', costWeight: 1, source: 'made up', scores }, { model: 'other/big', costWeight: 2, source: 'made up', scores }] };
    const api = fakeApi({ listModels: vi.fn(async () => withOther) as never });
    await open(api);
    type(en.editor.name, 'Chooser');
    type(en.editor.engine, 'auto');
    await screen.findByRole('table', { name: en.editor.modelTable });
    expect(box(en.editor.allowEngine('other')).disabled).toBe(true);
    fireEvent.click(box(en.editor.allowEngine('fake')));
    click(en.editor.save);
    await waitFor(() => expect(api.createBot).toHaveBeenCalledWith(expect.objectContaining({ model: 'auto', allowedEngines: ['fake'] })));
  });

  test('a bot already in auto opens that way, with its engines ticked', async () => {
    // The table names both engines, so both are offered to the router.
    const scores = { conversation: 61, extraction: 62, synthesis: 63, code: 64, reasoning: 65 };
    const both = { minScore: { low: 50, medium: 70, high: 85 }, models: [{ model: 'fake/fast', costWeight: 1, source: 'made up', scores }, { model: 'claude/haiku', costWeight: 2, source: 'made up', scores }] };
    await open(fakeApi({ listModels: vi.fn(async () => both) as never }), autoBot);
    expect(field(en.editor.engine).value).toBe('auto');
    expect(box(en.editor.allowEngine('fake')).checked).toBe(true);
    expect(box(en.editor.allowEngine('claude')).checked).toBe(false);
    expect(saveButton().disabled).toBe(false);
  });

  test('going to Automatic and back keeps the model that was chosen', async () => {
    await open(fakeApi(), existing);
    type(en.editor.engine, 'auto');
    type(en.editor.engine, 'fake');
    expect(field(en.editor.model).value).toBe('careful');
  });

  test('a fixed bot is saved without allowed engines, even if some were ticked while in Automatic', async () => {
    const api = fakeApi();
    await open(api, autoBot);
    type(en.editor.engine, 'fake');
    click(en.editor.save);
    await waitFor(() =>
      expect(api.updateBot).toHaveBeenCalledWith('helper', expect.objectContaining({ model: 'fake/fast', allowedEngines: [] })),
    );
  });

  test('in Automatic the model table is shown for reading, with where to edit it', async () => {
    const api = fakeApi();
    await open(api);
    expect(api.listModels).not.toHaveBeenCalled();
    type(en.editor.engine, 'auto');
    const table = await screen.findByRole('table', { name: en.editor.modelTable });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(within(rows[1]!).getByText('fake/fast')).toBeTruthy();
    expect(within(rows[2]!).getByText('95')).toBeTruthy();
    expect(screen.getByText(/models\.yaml/)).toBeTruthy();
    expect(table.querySelector('input, select, button')).toBeNull();
  });

  test('a row for a model no usable engine offers says so', async () => {
    const api = fakeApi({
      listModels: vi.fn(async () => ({
        minScore: { low: 50, medium: 70, high: 85 },
        models: ['fake/fast', 'fake/typo', 'claude/haiku'].map((model) => ({
          model,
          costWeight: 1,
          source: 's',
          scores: { conversation: 1, extraction: 1, synthesis: 1, code: 1, reasoning: 1 },
        })),
      })) as unknown as Api['listModels'],
    });
    await open(api);
    type(en.editor.engine, 'auto');
    const rows = within(await screen.findByRole('table', { name: en.editor.modelTable })).getAllByRole('row');
    expect(rows[1]!.textContent).not.toContain(en.editor.unavailable);
    expect(rows[2]!.textContent).toContain(en.editor.unavailable);
    expect(rows[3]!.textContent).toContain(en.editor.unavailable);
  });

  test('a table that cannot be read says so and does not block saving', async () => {
    const api = fakeApi({ listModels: vi.fn(async () => Promise.reject(new ApiError('generic', 500))) });
    await open(api);
    type(en.editor.name, 'Chooser');
    type(en.editor.engine, 'auto');
    expect(await screen.findByText(en.editor.modelTableUnavailable)).toBeTruthy();
    expect(saveButton().disabled).toBe(false);
  });

  test('a refused list of engines is explained under the boxes', async () => {
    const api = fakeApi({ createBot: vi.fn(async () => Promise.reject(new ApiError('invalid_bot', 400, 'allowedEngines'))) });
    await open(api);
    type(en.editor.name, 'Chooser');
    type(en.editor.engine, 'auto');
    click(en.editor.save);
    expect(await screen.findByText(en.editor.fieldErrors.allowedEngines)).toBeTruthy();
  });
});
