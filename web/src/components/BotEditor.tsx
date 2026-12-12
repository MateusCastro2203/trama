// Form to create or edit a bot. A bot is configuration: a name, instructions,
// which engine and model answer, which MCP servers it may use, and which of
// the core's own tools (such as handing a task to another bot) it gets.
//
// The window only picks from what the core offers. It can name an MCP server,
// never describe how one is started.

import { useEffect, useId, useState, type FormEvent } from 'react';
import type { BotConfig } from '../../../src/harness/harness.ts';
import type { InternalTool } from '../../../src/registry/registry.ts';
import { ApiError, type Api, type ConnectorTool, type EngineInfo, type McpServerInfo } from '../api.ts';
import { errorText, useT } from '../i18n/index.ts';

type Field = 'name' | 'instructions' | 'model' | 'mcpServers' | 'internalTools' | 'sensitiveTools';
const FIELDS: readonly string[] = ['name', 'instructions', 'model', 'mcpServers', 'internalTools', 'sensitiveTools'];
/** Joins a connector's name to a tool's name, as in the registry. */
const SEPARATOR = '__';

const usable = (engine: EngineInfo) => engine.installed && engine.loggedIn;

function splitModel(model: string): [engine: string, model: string] {
  const cut = model.indexOf('/');
  return cut < 0 ? [model, ''] : [model.slice(0, cut), model.slice(cut + 1)];
}

export function BotEditor(props: {
  api: Api;
  /** The bot being edited, or null to create one. */
  bot: BotConfig | null;
  onSaved: (bot: BotConfig) => void;
  onDeleted: () => void;
  onCancel: () => void;
}) {
  const { api, bot } = props;
  const { t, lang } = useT();
  const ids = useId();
  const [options, setOptions] = useState<{ engines: EngineInfo[]; servers: McpServerInfo[]; internal: string[] } | null>(null);

  const [name, setName] = useState(bot?.name ?? '');
  const [instructions, setInstructions] = useState(bot?.instructions ?? '');
  const [engine, setEngine] = useState(bot ? splitModel(bot.model)[0] : '');
  const [model, setModel] = useState(bot ? splitModel(bot.model)[1] : '');
  const [servers, setServers] = useState<string[]>(bot?.mcpServers ?? []);
  const [internal, setInternal] = useState<string[]>(bot?.internalTools ?? []);
  const [sensitive, setSensitive] = useState<string[]>(bot?.sensitiveTools ?? []);

  /** Tools of each checked connector: the list, 'error', or absent while loading. */
  const [toolsOf, setToolsOf] = useState<Record<string, ConnectorTool[] | 'error'>>({});

  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [fieldError, setFieldError] = useState<Field | null>(null);
  /** An error code, not a sentence: the text follows the interface language. */
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    Promise.all([api.listEngines(), api.listMcpServers(), api.listInternalTools()])
      .then(([engines, catalog, internalTools]) => {
        if (!alive) return;
        setOptions({ engines, servers: catalog, internal: internalTools });
        if (bot === null) {
          const first = engines.find(usable);
          if (first) {
            setEngine(first.id);
            setModel(first.models[0] ?? '');
          }
        }
      })
      .catch((error: unknown) => {
        if (alive) setNotice(error instanceof ApiError ? error.code : 'generic');
      });
    return () => {
      alive = false;
    };
  }, [api, bot]);

  // A checked connector is asked what it offers, so each tool can be marked.
  const checkedServers = servers.join('\n');
  useEffect(() => {
    let alive = true;
    for (const server of checkedServers === '' ? [] : checkedServers.split('\n')) {
      if (Object.hasOwn(toolsOf, server) || !options?.servers.some((s) => s.name === server)) continue;
      api.listConnectorTools(server).then(
        (tools) => alive && setToolsOf((all) => ({ ...all, [server]: tools })),
        () => alive && setToolsOf((all) => ({ ...all, [server]: 'error' })),
      );
    }
    return () => {
      alive = false;
    };
    // toolsOf is read, not watched: a list that arrived must not start the requests again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, checkedServers, options]);

  const title = bot ? t.editor.titleEdit(bot.name) : t.editor.titleNew;

  if (options === null) {
    return (
      <section className="editor" aria-label={title}>
        <h1>{title}</h1>
        {notice ? (
          <p className="editor-notice" role="alert">
            {errorText(t, notice)}
          </p>
        ) : (
          <p className="muted">{t.editor.loading}</p>
        )}
        <div className="editor-actions">
          <button type="button" className="secondary" onClick={props.onCancel}>
            {t.editor.cancel}
          </button>
        </div>
      </section>
    );
  }

  const engineInfo = options.engines.find((e) => e.id === engine);
  const offered = engineInfo?.models ?? [];
  /** The bot's own engine and model may be kept even while that engine is logged out. */
  const keepsOwnModel = bot !== null && bot.model === `${engine}/${model}`;
  const modelOk =
    engineInfo !== undefined && model !== '' && (offered.includes(model) || (!usable(engineInfo) && keepsOwnModel));
  const staleServers = servers.filter((server) => !options.servers.some((s) => s.name === server));
  const canSave = !busy && name.trim() !== '' && modelOk && staleServers.length === 0;

  function chooseEngine(id: string) {
    setEngine(id);
    setModel(options?.engines.find((e) => e.id === id)?.models[0] ?? '');
  }

  function toggleServer(server: string) {
    if (servers.includes(server)) {
      // A mark on a connector the bot no longer has would be refused.
      setSensitive((all) => all.filter((entry) => entry !== server && !entry.startsWith(server + SEPARATOR)));
    }
    setServers((all) => (all.includes(server) ? all.filter((s) => s !== server) : [...all, server]));
  }

  function toggleInternal(tool: string) {
    if (internal.includes(tool)) setSensitive((all) => all.filter((entry) => entry !== tool));
    setInternal((all) => (all.includes(tool) ? all.filter((x) => x !== tool) : [...all, tool]));
  }

  function toggleSensitive(entry: string) {
    setSensitive((all) => (all.includes(entry) ? all.filter((x) => x !== entry) : [...all, entry]));
  }

  /** Marking the whole connector replaces the marks on its tools. */
  function toggleWholeServer(server: string) {
    setSensitive((all) =>
      all.includes(server)
        ? all.filter((entry) => entry !== server)
        : [...all.filter((entry) => !entry.startsWith(server + SEPARATOR)), server],
    );
  }

  /** The boxes under a checked connector: one for all of it, one per tool. */
  function sensitiveBoxes(server: string) {
    const listed = toolsOf[server];
    const whole = sensitive.includes(server);
    const known = Array.isArray(listed) ? listed : [];
    // A mark on a tool the connector no longer lists is still shown, so it can be removed.
    const marked = sensitive
      .filter((entry) => entry.startsWith(server + SEPARATOR))
      .map((entry) => entry.slice(server.length + SEPARATOR.length))
      .filter((name) => !known.some((tool) => tool.name === name))
      .map((name) => ({ name, description: t.editor.unavailable }));
    return (
      <div className="sensitive">
        <label className="check">
          <input type="checkbox" aria-label={t.editor.askFirstAll(server)} checked={whole} onChange={() => toggleWholeServer(server)} />
          <span>{t.editor.askFirstAllShort}</span>
        </label>
        {listed === undefined && <p className="field-hint">{t.editor.loadingTools}</p>}
        {listed === 'error' && <p className="field-hint">{t.editor.toolsUnavailable}</p>}
        {[...known, ...marked].map((tool) => (
          <label key={tool.name} className="check">
            <input
              type="checkbox"
              aria-label={t.editor.askFirst(tool.name)}
              checked={whole || sensitive.includes(server + SEPARATOR + tool.name)}
              disabled={whole}
              onChange={() => toggleSensitive(server + SEPARATOR + tool.name)}
            />
            <span>
              <code>{tool.name}</code> <span className="tag-inline">{t.editor.askFirstShort}</span>
              <span className="field-hint">{tool.description}</span>
            </span>
          </label>
        ))}
      </div>
    );
  }

  function fail(error: unknown) {
    if (error instanceof ApiError && error.code === 'invalid_bot' && FIELDS.includes(error.field ?? '')) {
      setFieldError(error.field as Field);
    } else {
      setNotice(error instanceof ApiError ? error.code : 'generic');
    }
    setBusy(false);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!canSave) return;
    setBusy(true);
    setFieldError(null);
    setNotice(null);
    const input = { name, instructions, model: `${engine}/${model}`, mcpServers: servers, internalTools: internal as InternalTool[], sensitiveTools: sensitive, allowedEngines: bot?.allowedEngines ?? [] };
    try {
      props.onSaved(bot ? await api.updateBot(bot.id, input) : await api.createBot(input));
    } catch (error) {
      fail(error);
    }
  }

  async function remove() {
    if (bot === null) return;
    setBusy(true);
    setNotice(null);
    try {
      await api.deleteBot(bot.id);
      props.onDeleted();
    } catch (error) {
      setConfirming(false);
      fail(error);
    }
  }

  const errorFor = (field: Field) =>
    fieldError === field ? (
      <p className="field-error" role="alert" id={`${ids}-${field}-error`}>
        {t.editor.fieldErrors[field]}
      </p>
    ) : null;
  const invalid = (field: Field) =>
    fieldError === field ? { 'aria-invalid': true as const, 'aria-describedby': `${ids}-${field}-error` } : {};

  const engineLabel = (e: EngineInfo) =>
    !e.installed ? `${e.id} (${t.editor.notInstalled})` : !e.loggedIn ? `${e.id} (${t.editor.notLoggedIn})` : e.id;

  return (
    <form className="editor" aria-label={title} onSubmit={(event) => void save(event)}>
      <h1>{title}</h1>
      {notice && (
        <p className="editor-notice" role="alert">
          {errorText(t, notice)}
        </p>
      )}

      <label htmlFor={`${ids}-name`}>{t.editor.name}</label>
      <input
        id={`${ids}-name`}
        value={name}
        maxLength={40}
        autoComplete="off"
        onChange={(e) => setName(e.target.value)}
        {...invalid('name')}
      />
      {errorFor('name')}

      <label htmlFor={`${ids}-instructions`}>{t.editor.instructions}</label>
      <textarea
        id={`${ids}-instructions`}
        value={instructions}
        rows={8}
        onChange={(e) => setInstructions(e.target.value)}
        {...invalid('instructions')}
      />
      <p className="field-hint">{t.editor.instructionsHint}</p>
      {errorFor('instructions')}

      <div className="editor-row">
        <div>
          <label htmlFor={`${ids}-engine`}>{t.editor.engine}</label>
          <select id={`${ids}-engine`} value={engine} onChange={(e) => chooseEngine(e.target.value)} {...invalid('model')}>
            {engine !== '' && !engineInfo && (
              <option value={engine}>
                {engine} ({t.editor.unavailable})
              </option>
            )}
            {engine === '' && <option value="" />}
            {options.engines.map((e) => (
              <option key={e.id} value={e.id} disabled={!usable(e) && e.id !== engine}>
                {engineLabel(e)}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${ids}-model`}>{t.editor.model}</label>
          <select id={`${ids}-model`} value={model} onChange={(e) => setModel(e.target.value)} {...invalid('model')}>
            {!offered.includes(model) && (
              <option value={model}>{model === '' ? '' : `${model} (${t.editor.unavailable})`}</option>
            )}
            {offered.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </div>
      </div>
      {errorFor('model')}

      <fieldset>
        <legend>{t.editor.mcpServers}</legend>
        {options.servers.length === 0 && staleServers.length === 0 && <p className="muted">{t.editor.noMcpServers}</p>}
        {options.servers.map((server) => (
          <div key={server.name}>
            <label className="check">
              <input type="checkbox" checked={servers.includes(server.name)} onChange={() => toggleServer(server.name)} />
              <span>
                <code>{server.name}</code>
                <span className="field-hint">{server.description[lang]}</span>
              </span>
            </label>
            {servers.includes(server.name) && sensitiveBoxes(server.name)}
          </div>
        ))}
        {staleServers.map((server) => (
          <label key={server} className="check stale">
            <input type="checkbox" checked onChange={() => toggleServer(server)} />
            <span>
              <code>{server}</code>
              <span className="field-hint">{t.editor.unavailable}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {errorFor('mcpServers')}

      {options.internal.length > 0 && (
        <fieldset>
          <legend>{t.editor.internalTools}</legend>
          {options.internal.map((tool) => (
            <div key={tool}>
              <label className="check">
                <input type="checkbox" checked={internal.includes(tool)} onChange={() => toggleInternal(tool)} />
                <span>
                  <code>{tool}</code>
                  <span className="field-hint">{t.editor.internalToolHints[tool] ?? ''}</span>
                </span>
              </label>
              {internal.includes(tool) && (
                <div className="sensitive">
                  <label className="check">
                    <input
                      type="checkbox"
                      aria-label={t.editor.askFirst(tool)}
                      checked={sensitive.includes(tool)}
                      onChange={() => toggleSensitive(tool)}
                    />
                    <span>{t.editor.askFirstShort}</span>
                  </label>
                </div>
              )}
            </div>
          ))}
        </fieldset>
      )}
      {errorFor('internalTools')}
      {errorFor('sensitiveTools')}

      {(!modelOk || staleServers.length > 0) && <p className="field-hint">{t.editor.chooseValid}</p>}

      {confirming && bot ? (
        <div className="editor-actions confirm">
          <p>{t.editor.confirmDelete(bot.name)}</p>
          <button type="button" className="danger" disabled={busy} onClick={() => void remove()}>
            {t.editor.confirmYes}
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={() => setConfirming(false)}>
            {t.editor.confirmNo}
          </button>
        </div>
      ) : (
        <div className="editor-actions">
          <button type="submit" disabled={!canSave}>
            {t.editor.save}
          </button>
          <button type="button" className="secondary" onClick={props.onCancel}>
            {t.editor.cancel}
          </button>
          {bot && (
            <button type="button" className="danger push" disabled={busy} onClick={() => setConfirming(true)}>
              {t.editor.delete}
            </button>
          )}
        </div>
      )}
    </form>
  );
}
