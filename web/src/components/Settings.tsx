import { useEffect, useId, useState, type FormEvent } from 'react';
import { ApiError, type Api, type McpServerInfo } from '../api.ts';
import { errorText, useT, type Lang } from '../i18n/index.ts';

/** What the form hands to the shell. The shell shows it in a native box before anything is added. */
export type McpServerDraft = { name: string; description: string; command: string; args: string[]; env: Record<string, string> };
export type AddMcpResult = { ok: true; server: McpServerInfo } | { ok: false; error: string; field?: string };
export type AddMcpServer = (draft: McpServerDraft, lang: Lang) => Promise<AddMcpResult>;

const FIELDS = ['name', 'description', 'command', 'args', 'env'] as const;
type Field = (typeof FIELDS)[number];

/** One argument per line. Empty lines are dropped; nothing else is changed. */
export function parseArgs(text: string): string[] {
  return text.split('\n').filter((line) => line !== '');
}

/** One `NAME=value` per line. Null when a line is not that, or a name comes twice. */
export function parseEnv(text: string): Record<string, string> | null {
  const env: Record<string, string> = {};
  for (const line of text.split('\n')) {
    if (line === '') continue;
    const at = line.indexOf('=');
    if (at <= 0) return null;
    const name = line.slice(0, at);
    if (Object.hasOwn(env, name)) return null;
    env[name] = line.slice(at + 1);
  }
  return env;
}

type Check = { state: 'running' } | { state: 'ok'; tools: string[] } | { state: 'failed'; code: string };

/** The connectors (MCP servers): the ones that come with the app and the ones the person added. */
export function Settings(props: {
  api: Pick<Api, 'listMcpCatalog' | 'listConnectorTools' | 'deleteMcpServer'>;
  /** Null outside the desktop app: only the shell can ask the person and add. */
  addMcpServer: AddMcpServer | null;
  onClose: () => void;
}) {
  const { t, lang } = useT();
  const ts = t.settings;
  const { api } = props;
  const ids = useId();
  const [catalog, setCatalog] = useState<{ servers: McpServerInfo[]; canAdd: boolean } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [checks, setChecks] = useState<Record<string, Check>>({});
  const [confirming, setConfirming] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ name: string; code: string } | null>(null);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('');
  const [env, setEnv] = useState('');
  const [busy, setBusy] = useState(false);
  const [fieldError, setFieldError] = useState<Field | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);

  const codeOf = (error: unknown) => (error instanceof ApiError ? error.code : 'generic');
  const load = () =>
    api.listMcpCatalog().then(
      (loaded) => {
        setCatalog(loaded);
        setLoadError(null);
      },
      (error: unknown) => setLoadError(codeOf(error)),
    );
  useEffect(() => {
    void load();
    // Read once when the screen opens; later reads follow a change made here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  function check(server: string) {
    setChecks((all) => ({ ...all, [server]: { state: 'running' } }));
    api.listConnectorTools(server).then(
      (tools) => setChecks((all) => ({ ...all, [server]: { state: 'ok', tools: tools.map((tool) => tool.name) } })),
      (error: unknown) => setChecks((all) => ({ ...all, [server]: { state: 'failed', code: codeOf(error) } })),
    );
  }

  async function remove(server: string) {
    setRowError(null);
    try {
      await api.deleteMcpServer(server);
      setConfirming(null);
      setAdded(null);
      await load();
    } catch (error) {
      setConfirming(null);
      setRowError({ name: server, code: codeOf(error) });
    }
  }

  const canAdd = props.addMcpServer !== null && catalog !== null && catalog.canAdd;
  const canSubmit = canAdd && !busy && name !== '' && command !== '';

  async function add(event: FormEvent) {
    event.preventDefault();
    if (!canSubmit || props.addMcpServer === null) return;
    setFieldError(null);
    setNotice(null);
    setAdded(null);
    const parsedEnv = parseEnv(env);
    if (parsedEnv === null) return setFieldError('env');
    setBusy(true);
    const draft = { name, description, command, args: parseArgs(args), env: parsedEnv };
    const result = await props.addMcpServer(draft, lang).catch((): AddMcpResult => ({ ok: false, error: 'failed' }));
    setBusy(false);
    if (result.ok) {
      setName('');
      setDescription('');
      setCommand('');
      setArgs('');
      setEnv('');
      setAdded(result.server.name);
      await load();
      return;
    }
    // The person said no in the box: nothing went wrong.
    if (result.error === 'cancelled') return;
    const field = result.error === 'invalid_mcp_server' ? FIELDS.find((item) => item === result.field) : undefined;
    if (field) setFieldError(field);
    else setNotice(result.error);
  }

  const errorFor = (field: Field) =>
    fieldError === field ? (
      <p className="field-error" role="alert" id={`${ids}-${field}-error`}>
        {ts.fieldErrors[field]}
      </p>
    ) : null;
  const invalid = (field: Field) => (fieldError === field ? { 'aria-invalid': true as const, 'aria-describedby': `${ids}-${field}-error` } : {});
  const clear = (field: Field) => {
    if (fieldError === field) setFieldError(null);
  };

  return (
    <form className="editor settings" aria-label={ts.title} onSubmit={(event) => void add(event)}>
      <h1>{ts.title}</h1>

      <fieldset>
        <legend>{ts.connectors}</legend>
        <p className="field-hint">{ts.connectorsHint}</p>
        {loadError !== null && (
          <p className="composer-error" role="alert">
            {errorText(t, loadError)}
          </p>
        )}
        {catalog === null && loadError === null && <p className="field-hint">{ts.loading}</p>}
        <ul className="connectors">
          {(catalog?.servers ?? []).map((server) => {
            const state = checks[server.name];
            return (
              <li key={server.name} className="connector">
                <div className="connector-head">
                  <code className="connector-name">{server.name}</code>
                  {server.builtIn && <span className="chip">{ts.builtIn}</span>}
                  <button type="button" className="secondary push" disabled={state?.state === 'running'} onClick={() => check(server.name)}>
                    {ts.test}
                  </button>
                  {!server.builtIn && confirming !== server.name && (
                    <button type="button" className="danger" onClick={() => setConfirming(server.name)}>
                      {ts.remove}
                    </button>
                  )}
                </div>
                <p className="connector-about">{server.description[lang]}</p>
                {!server.builtIn && <code className="connector-command">{[server.command, ...server.args].join(' ')}</code>}
                {!server.builtIn && server.envNames.length > 0 && <p className="field-hint">{ts.envNames(server.envNames.join(', '))}</p>}
                {state?.state === 'running' && <p className="field-hint">{ts.testing}</p>}
                {state?.state === 'ok' && (
                  <p className="field-hint" role="status">
                    {state.tools.length > 0 ? ts.tools(state.tools.join(', ')) : ts.noTools}
                  </p>
                )}
                {state?.state === 'failed' && (
                  <p className="field-error" role="alert">
                    {errorText(t, state.code)}
                  </p>
                )}
                {rowError?.name === server.name && (
                  <p className="field-error" role="alert">
                    {errorText(t, rowError.code)}
                  </p>
                )}
                {confirming === server.name && (
                  <div className="editor-actions confirm">
                    <p>{ts.confirmRemove(server.name)}</p>
                    <button type="button" className="danger" onClick={() => void remove(server.name)}>
                      {t.editor.confirmYes}
                    </button>
                    <button type="button" className="secondary" onClick={() => setConfirming(null)}>
                      {t.editor.confirmNo}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {added !== null && (
          <p className="field-hint" role="status">
            {ts.added(added)}
          </p>
        )}
      </fieldset>

      <fieldset>
        <legend>{ts.addTitle}</legend>
        <p className="field-hint">{canAdd || catalog === null ? ts.addHint : ts.appOnly}</p>
        {notice && (
          <p className="composer-error" role="alert">
            {errorText(t, notice)}
          </p>
        )}

        <label htmlFor={`${ids}-name`}>{ts.name}</label>
        <input id={`${ids}-name`} type="text" value={name} maxLength={40} spellCheck={false} autoCapitalize="off" {...invalid('name')} onChange={(event) => (setName(event.target.value), clear('name'))} />
        <p className="field-hint">{ts.nameHint}</p>
        {errorFor('name')}

        <label htmlFor={`${ids}-description`}>{ts.description}</label>
        <input id={`${ids}-description`} type="text" value={description} maxLength={200} {...invalid('description')} onChange={(event) => (setDescription(event.target.value), clear('description'))} />
        {errorFor('description')}

        <label htmlFor={`${ids}-command`}>{ts.command}</label>
        <input id={`${ids}-command`} type="text" className="mono" value={command} spellCheck={false} autoCapitalize="off" {...invalid('command')} onChange={(event) => (setCommand(event.target.value), clear('command'))} />
        <p className="field-hint">{ts.commandHint}</p>
        {errorFor('command')}

        <label htmlFor={`${ids}-args`}>{ts.args}</label>
        <textarea id={`${ids}-args`} className="mono short" value={args} spellCheck={false} {...invalid('args')} onChange={(event) => (setArgs(event.target.value), clear('args'))} />
        <p className="field-hint">{ts.argsHint}</p>
        {errorFor('args')}

        <label htmlFor={`${ids}-env`}>{ts.env}</label>
        <textarea id={`${ids}-env`} className="mono short" value={env} spellCheck={false} {...invalid('env')} onChange={(event) => (setEnv(event.target.value), clear('env'))} />
        <p className="field-hint">{ts.envHint}</p>
        {errorFor('env')}
      </fieldset>

      <div className="editor-actions">
        <button type="submit" disabled={!canSubmit}>
          {ts.add}
        </button>
        <button type="button" className="secondary" onClick={props.onClose}>
          {ts.close}
        </button>
      </div>
    </form>
  );
}
