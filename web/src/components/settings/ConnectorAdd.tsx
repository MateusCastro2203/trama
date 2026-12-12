import { useEffect, useId, useState, type FormEvent } from 'react';
import type { BotConfig } from '../../../../src/harness/harness.ts';
import { ApiError } from '../../api.ts';
import { parseCommandLine, parseMcpJson, suggestName, type ParsedCommand } from '../../connector-input.ts';
import { errorText, useT } from '../../i18n/index.ts';
import { applyConnectorBots, BotPicker, type AddMcpResult, type AddMcpServer, type ConnectorsApi } from './Connectors.tsx';

const MODES = ['line', 'json', 'fields'] as const;
type Mode = (typeof MODES)[number];
const FIELDS = ['name', 'description', 'command', 'args', 'env'] as const;
type Field = (typeof FIELDS)[number];
type EnvRow = { key: number; name: string; value: string };

/** One argument per line. Empty lines are dropped; nothing else is changed. */
export function parseArgs(text: string): string[] {
  return text.split('\n').filter((line) => line !== '');
}

/** The rows as variables. Null when a value has no name, or a name comes twice. Rows left wholly empty are ignored. */
export function envFromRows(rows: { name: string; value: string }[]): Record<string, string> | null {
  const env: Record<string, string> = {};
  for (const row of rows) {
    if (row.name === '' && row.value === '') continue;
    if (row.name === '' || Object.hasOwn(env, row.name)) return null;
    env[row.name] = row.value;
  }
  return env;
}

/**
 * Adding a connector, in three steps the person can see: say which one,
 * confirm in the system box, choose the bots that use it.
 */
export function ConnectorAdd(props: {
  api: ConnectorsApi;
  addMcpServer: AddMcpServer;
  bots: BotConfig[];
  /** Names already taken, to offer a free one. */
  catalog: string[];
  onBotsChanged: () => void | Promise<void>;
  /** The name that was added, or null when the person gave up. */
  onDone: (added: string | null) => void;
}) {
  const { t, lang } = useT();
  const ta = t.settings.connectors.adding;
  const ids = useId();
  const { api, bots } = props;

  const [mode, setMode] = useState<Mode>('line');
  const [line, setLine] = useState('');
  const [json, setJson] = useState('');
  const [picked, setPicked] = useState(0);
  const [command, setCommand] = useState('');
  const [argsText, setArgsText] = useState('');
  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [description, setDescription] = useState('');
  const [rows, setRows] = useState<EnvRow[]>([]);
  const [nextKey, setNextKey] = useState(1);

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [fieldError, setFieldError] = useState<Field | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const [tools, setTools] = useState<{ state: 'running' } | { state: 'ok'; count: number } | { state: 'failed'; code: string } | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [finishing, setFinishing] = useState(false);
  const [botsFailed, setBotsFailed] = useState<string | null>(null);

  const jsonParsed = mode === 'json' && json.trim() !== '' ? parseMcpJson(json) : null;
  const lineParsed = mode === 'line' && line.trim() !== '' ? parseCommandLine(line) : null;
  const servers = jsonParsed?.ok ? jsonParsed.value : [];
  const fromJson = servers[Math.min(picked, Math.max(servers.length - 1, 0))];
  const parsed: ParsedCommand | null =
    mode === 'line' ? (lineParsed?.ok ? lineParsed.value : null) : mode === 'json' ? (fromJson ?? null) : command === '' ? null : { command, args: parseArgs(argsText), env: {} };
  const parseError = mode === 'line' && lineParsed && !lineParsed.ok ? ta.lineErrors[lineParsed.error] : mode === 'json' && jsonParsed && !jsonParsed.ok ? ta.jsonErrors[jsonParsed.error] : null;

  const freeName = (wanted: string) => {
    if (!props.catalog.includes(wanted)) return wanted;
    for (let n = 2; n < 100; n += 1) {
      const candidate = `${wanted.slice(0, 37)}-${n}`;
      if (!props.catalog.includes(candidate)) return candidate;
    }
    return wanted;
  };
  /** What was pasted fills the variables and, until the person types one, the name. */
  function adopt(value: ParsedCommand & { name?: string }) {
    let key = nextKey;
    setRows(Object.entries(value.env).map(([envName, envValue]) => ({ key: (key += 1), name: envName, value: envValue })));
    setNextKey(key + 1);
    if (!nameTouched) setName(freeName(value.name ?? suggestName(value.command, value.args)));
  }
  const edited = () => {
    setFieldError(null);
    setNotice(null);
    setCancelled(false);
  };

  function onLine(text: string) {
    setLine(text);
    edited();
    const result = text.trim() === '' ? null : parseCommandLine(text);
    if (result?.ok) adopt(result.value);
  }
  function onJson(text: string, index = 0) {
    setJson(text);
    setPicked(index);
    edited();
    const result = text.trim() === '' ? null : parseMcpJson(text);
    const server = result?.ok ? result.value[index] : undefined;
    if (server) adopt(server);
  }
  function onCommand(text: string, nextArgs = argsText) {
    setCommand(text);
    setArgsText(nextArgs);
    edited();
    if (!nameTouched && text !== '') setName(freeName(suggestName(text, parseArgs(nextArgs))));
  }

  const canContinue = step === 1 && parsed !== null && name !== '';

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canContinue || parsed === null) return;
    edited();
    const env = envFromRows(rows);
    if (env === null) return setFieldError('env');
    setStep(2);
    const draft = { name, description, command: parsed.command, args: parsed.args, env };
    const result = await props.addMcpServer(draft, lang).catch((): AddMcpResult => ({ ok: false, error: 'failed' }));
    if (result.ok) {
      setAdded(result.server.name);
      setStep(3);
      return;
    }
    setStep(1);
    // The person said no in the box: nothing went wrong, and it is said so.
    if (result.error === 'cancelled') return setCancelled(true);
    const field = result.error === 'invalid_mcp_server' ? FIELDS.find((item) => item === result.field) : undefined;
    if (field) setFieldError(field);
    else setNotice(result.error);
  }

  // Once added, see at once whether it answers.
  useEffect(() => {
    if (added === null) return;
    let current = true;
    setTools({ state: 'running' });
    api.listConnectorTools(added).then(
      (list) => current && setTools({ state: 'ok', count: list.length }),
      (error: unknown) => current && setTools({ state: 'failed', code: error instanceof ApiError ? error.code : 'generic' }),
    );
    return () => {
      current = false;
    };
  }, [api, added]);

  async function finish() {
    if (added === null) return;
    setFinishing(true);
    setBotsFailed(null);
    const failed = chosen.size === 0 ? [] : await applyConnectorBots(api, added, bots, chosen, [...props.catalog, added]);
    if (chosen.size > 0) await props.onBotsChanged();
    if (failed.length > 0) {
      setFinishing(false);
      setChosen(new Set());
      return setBotsFailed(failed.join(', '));
    }
    props.onDone(added);
  }

  const errorFor = (field: Field) =>
    fieldError === field ? (
      <p className="field-error" role="alert" id={`${ids}-${field}-error`}>
        {ta.fieldErrors[field]}
      </p>
    ) : null;
  const invalid = (field: Field) => (fieldError === field ? { 'aria-invalid': true as const, 'aria-describedby': `${ids}-${field}-error` } : {});

  const steps = (
    <ol className="settings-steps" aria-label={ta.steps}>
      {([1, 2, 3] as const).map((n) => (
        <li key={n} aria-current={step === n ? 'step' : undefined}>
          <small>{ta.step(n)}</small>
          {ta.stepNames[n - 1]}
        </li>
      ))}
    </ol>
  );

  if (step === 3 && added !== null) {
    return (
      <section className="settings-section" aria-label={ta.title}>
        <h2>{ta.title}</h2>
        {steps}
        <div className="settings-card padded">
          <p className="connector-state" data-state={tools?.state ?? 'running'} role="status">
            <i aria-hidden="true" />
            {tools === null || tools.state === 'running' ? ta.addedChecking(added) : tools.state === 'ok' ? ta.addedWorking(added, tools.count) : ta.addedNotAnswering(added)}
          </p>
          {bots.length > 0 && (
            <>
              <p className="settings-label">{ta.whichBots}</p>
              <BotPicker
                bots={bots}
                chosen={chosen}
                label={ta.whichBots}
                onToggle={(botId) => {
                  const next = new Set(chosen);
                  if (!next.delete(botId)) next.add(botId);
                  setChosen(next);
                }}
              />
              <p className="field-hint">{ta.whichBotsHint}</p>
            </>
          )}
          {botsFailed !== null && (
            <p className="field-error" role="alert">
              {t.settings.connectors.botsFailed(botsFailed)}
            </p>
          )}
        </div>
        <div className="editor-actions">
          <button type="button" disabled={finishing} onClick={() => void finish()}>
            {ta.finish}
          </button>
        </div>
      </section>
    );
  }

  return (
    <form className="settings-section editor-fields" aria-label={ta.title} onSubmit={(event) => void submit(event)}>
      <h2>{ta.title}</h2>
      <p className="settings-lead">{ta.lead}</p>
      {steps}

      <div className="settings-card padded">
        <p className="settings-label" id={`${ids}-how`}>
          {ta.how}
        </p>
        <div className="settings-modes" role="group" aria-labelledby={`${ids}-how`}>
          {MODES.map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={mode === id}
              onClick={() => {
                setMode(id);
                edited();
              }}
            >
              {ta.modes[id]}
            </button>
          ))}
        </div>

        {mode === 'line' && (
          <>
            <p className="field-hint">{ta.lineHint}</p>
            <label htmlFor={`${ids}-line`}>{ta.line}</label>
            <textarea id={`${ids}-line`} className="mono short" value={line} spellCheck={false} placeholder={ta.linePlaceholder} {...invalid('command')} onChange={(event) => onLine(event.target.value)} />
          </>
        )}
        {mode === 'json' && (
          <>
            <p className="field-hint">{ta.jsonHint}</p>
            <label htmlFor={`${ids}-json`}>{ta.json}</label>
            <textarea id={`${ids}-json`} className="mono" value={json} spellCheck={false} placeholder={ta.jsonPlaceholder} {...invalid('command')} onChange={(event) => onJson(event.target.value)} />
            {servers.length > 1 && (
              <>
                <label htmlFor={`${ids}-pick`}>{ta.pickServer(servers.length)}</label>
                <select id={`${ids}-pick`} value={picked} onChange={(event) => onJson(json, Number(event.target.value))}>
                  {servers.map((server, index) => (
                    <option key={`${server.name}-${index}`} value={index}>
                      {server.name}
                    </option>
                  ))}
                </select>
              </>
            )}
          </>
        )}
        {mode === 'fields' && (
          <>
            <label htmlFor={`${ids}-command`}>{ta.command}</label>
            <input id={`${ids}-command`} type="text" className="mono" value={command} spellCheck={false} autoCapitalize="off" {...invalid('command')} onChange={(event) => onCommand(event.target.value)} />
            <p className="field-hint">{ta.commandHint}</p>
            <label htmlFor={`${ids}-args`}>{ta.args}</label>
            <textarea id={`${ids}-args`} className="mono short" value={argsText} spellCheck={false} {...invalid('args')} onChange={(event) => onCommand(command, event.target.value)} />
            <p className="field-hint">{ta.argsHint}</p>
          </>
        )}
        {parseError !== null && (
          <p className="field-error" role="alert">
            {parseError}
          </p>
        )}
        {errorFor('command')}
        {errorFor('args')}

        {parsed !== null && mode !== 'fields' && (
          <dl className="connector-preview" aria-label={ta.understood}>
            <dt>{ta.program}</dt>
            <dd>{parsed.command}</dd>
            {parsed.args.map((arg, index) => (
              <div key={index}>
                <dt>{ta.argument(index + 1)}</dt>
                <dd>{arg === '' ? ta.emptyArg : arg}</dd>
              </div>
            ))}
          </dl>
        )}
        {parsed !== null && mode !== 'fields' && <p className="field-hint">{ta.understoodHint}</p>}

        <label htmlFor={`${ids}-name`}>{ta.name}</label>
        <input
          id={`${ids}-name`}
          type="text"
          value={name}
          maxLength={40}
          spellCheck={false}
          autoCapitalize="off"
          {...invalid('name')}
          onChange={(event) => {
            setName(event.target.value);
            setNameTouched(true);
            edited();
          }}
        />
        <p className="field-hint">{ta.nameHint}</p>
        {errorFor('name')}

        <label htmlFor={`${ids}-description`}>{ta.description}</label>
        <input
          id={`${ids}-description`}
          type="text"
          value={description}
          maxLength={200}
          {...invalid('description')}
          onChange={(event) => {
            setDescription(event.target.value);
            edited();
          }}
        />
        {errorFor('description')}

        <p className="settings-label">{ta.env}</p>
        {rows.map((row, index) => (
          <div key={row.key} className="env-row">
            <input
              type="text"
              className="mono"
              aria-label={ta.envName(index + 1)}
              placeholder={ta.envNamePlaceholder}
              value={row.name}
              spellCheck={false}
              autoCapitalize="off"
              onChange={(event) => {
                setRows(rows.map((item) => (item.key === row.key ? { ...item, name: event.target.value } : item)));
                edited();
              }}
            />
            <input
              type="text"
              className="mono"
              aria-label={ta.envValue(index + 1)}
              placeholder={ta.envValuePlaceholder}
              value={row.value}
              spellCheck={false}
              autoCapitalize="off"
              onChange={(event) => {
                setRows(rows.map((item) => (item.key === row.key ? { ...item, value: event.target.value } : item)));
                edited();
              }}
            />
            <button type="button" className="ghost" aria-label={ta.envRemove(index + 1)} onClick={() => setRows(rows.filter((item) => item.key !== row.key))}>
              ×
            </button>
          </div>
        ))}
        <button
          type="button"
          className="ghost"
          onClick={() => {
            setRows([...rows, { key: nextKey, name: '', value: '' }]);
            setNextKey(nextKey + 1);
          }}
        >
          + {ta.envAdd}
        </button>
        <p className="field-hint">{ta.envHint}</p>
        {errorFor('env')}
      </div>

      {notice && (
        <p className="composer-error" role="alert">
          {errorText(t, notice)}
        </p>
      )}
      {cancelled && (
        <p className="field-hint" role="status">
          {ta.cancelledInBox}
        </p>
      )}
      {step === 2 && (
        <p className="field-hint" role="status">
          {ta.waitingBox}
        </p>
      )}

      <div className="editor-actions">
        <button type="submit" disabled={!canContinue}>
          {ta.continue}
        </button>
        <button type="button" className="secondary" disabled={step === 2} onClick={() => props.onDone(null)}>
          {t.editor.cancel}
        </button>
      </div>
    </form>
  );
}
