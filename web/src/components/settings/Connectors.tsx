import { useEffect, useRef, useState } from 'react';
import type { BotConfig } from '../../../../src/harness/harness.ts';
import { ApiError, type Api, type McpServerInfo } from '../../api.ts';
import { errorText, useT, type Lang } from '../../i18n/index.ts';
import { botWithConnector } from './bots.ts';
import { ConnectorAdd } from './ConnectorAdd.tsx';

/** What the form hands to the shell. The shell shows it in a native box before anything is added. */
export type McpServerDraft = { name: string; description: string; command: string; args: string[]; env: Record<string, string> };
export type AddMcpResult = { ok: true; server: McpServerInfo } | { ok: false; error: string; field?: string };
export type AddMcpServer = (draft: McpServerDraft, lang: Lang) => Promise<AddMcpResult>;

export type ConnectorsApi = Pick<Api, 'listMcpCatalog' | 'listConnectorTools' | 'deleteMcpServer' | 'updateBot'>;
type Check = { state: 'running' } | { state: 'ok'; tools: string[] } | { state: 'failed'; code: string };

const codeOf = (error: unknown) => (error instanceof ApiError ? error.code : 'generic');

/**
 * Turns a connector on in `chosen` and off in every other bot. Bots that could
 * not be changed (one that is answering, say) come back by name.
 */
export async function applyConnectorBots(api: Pick<Api, 'updateBot'>, server: string, bots: BotConfig[], chosen: ReadonlySet<string>, catalog: readonly string[]): Promise<string[]> {
  const failed: string[] = [];
  for (const bot of bots) {
    const on = chosen.has(bot.id);
    if (bot.mcpServers.includes(server) === on) continue;
    await api.updateBot(bot.id, botWithConnector(bot, server, on, catalog)).catch(() => failed.push(bot.name));
  }
  return failed;
}

/** The bots as buttons that are on or off. */
export function BotPicker(props: { bots: BotConfig[]; chosen: ReadonlySet<string>; onToggle: (botId: string) => void; label: string }) {
  return (
    <div className="bot-picker" role="group" aria-label={props.label}>
      {props.bots.map((bot) => (
        <button key={bot.id} type="button" aria-pressed={props.chosen.has(bot.id)} onClick={() => props.onToggle(bot.id)}>
          {bot.name}
        </button>
      ))}
    </div>
  );
}

/** The connectors (MCP servers): what each one is, whether it answers, which bots use it. */
export function Connectors(props: {
  api: ConnectorsApi;
  addMcpServer: AddMcpServer | null;
  bots: BotConfig[];
  onBotsChanged: () => void | Promise<void>;
}) {
  const { t, lang } = useT();
  const tc = t.settings.connectors;
  const { api, bots } = props;
  const [catalog, setCatalog] = useState<{ servers: McpServerInfo[]; canAdd: boolean } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [checks, setChecks] = useState<Record<string, Check>>({});
  const [adding, setAdding] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [picking, setPicking] = useState<{ server: string; chosen: Set<string>; busy: boolean } | null>(null);
  const [rowNote, setRowNote] = useState<{ server: string; text: string; failed: boolean } | null>(null);

  /** Connectors already checked since the section opened. */
  const checked = useRef(new Set<string>());

  function check(server: string) {
    setChecks((all) => ({ ...all, [server]: { state: 'running' } }));
    api.listConnectorTools(server).then(
      (tools) => setChecks((all) => ({ ...all, [server]: { state: 'ok', tools: tools.map((tool) => tool.name) } })),
      (error: unknown) => setChecks((all) => ({ ...all, [server]: { state: 'failed', code: codeOf(error) } })),
    );
  }

  /** Reads the list; a connector not checked yet is checked now, so its state shows without a click. */
  async function load(recheck: string[] = []) {
    try {
      const loaded = await api.listMcpCatalog();
      setCatalog(loaded);
      setLoadError(null);
      for (const server of loaded.servers) {
        if (checked.current.has(server.name) && !recheck.includes(server.name)) continue;
        checked.current.add(server.name);
        check(server.name);
      }
    } catch (error) {
      setLoadError(codeOf(error));
    }
  }
  useEffect(() => {
    void load();
    // Read once when the section opens; later reads follow a change made here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  const names = (catalog?.servers ?? []).map((server) => server.name);
  const canAdd = props.addMcpServer !== null && catalog !== null && catalog.canAdd;

  async function remove(server: string) {
    setRowNote(null);
    try {
      await api.deleteMcpServer(server);
      setConfirming(null);
      // Another connector may get this name later: what was known about this one is forgotten.
      checked.current.delete(server);
      setChecks(({ [server]: _gone, ...rest }) => rest);
      await load();
      await props.onBotsChanged();
    } catch (error) {
      setConfirming(null);
      setRowNote({ server, text: errorText(t, codeOf(error)), failed: true });
    }
  }

  async function saveBots() {
    if (picking === null) return;
    setPicking({ ...picking, busy: true });
    const failed = await applyConnectorBots(api, picking.server, bots, picking.chosen, names);
    await props.onBotsChanged();
    setRowNote(failed.length > 0 ? { server: picking.server, text: tc.botsFailed(failed.join(', ')), failed: true } : { server: picking.server, text: tc.botsSaved, failed: false });
    setPicking(null);
  }

  if (adding && props.addMcpServer !== null) {
    return (
      <ConnectorAdd
        api={api}
        addMcpServer={props.addMcpServer}
        bots={bots}
        catalog={names}
        onBotsChanged={props.onBotsChanged}
        onDone={(added) => {
          setAdding(false);
          void load(added === null ? [] : [added]);
        }}
      />
    );
  }

  const usedBy = (server: string) => {
    const users = bots.filter((bot) => bot.mcpServers.includes(server)).map((bot) => bot.name);
    if (users.length === 0) return tc.usedByNone;
    return users.length <= 2 ? tc.usedBy(users.join(', ')) : tc.usedByCount(users.length);
  };

  return (
    <section className="settings-section" aria-label={t.settings.sectionNames.connectors}>
      <p className="settings-lead">{tc.lead}</p>

      <div className="settings-bar">
        <h2>{tc.listTitle}</h2>
        <button type="button" className="primary" disabled={!canAdd} onClick={() => setAdding(true)}>
          + {tc.add}
        </button>
      </div>
      {catalog !== null && !canAdd && <p className="field-hint">{tc.appOnly}</p>}
      {loadError !== null && (
        <p className="composer-error" role="alert">
          {errorText(t, loadError)}
        </p>
      )}
      {catalog === null && loadError === null && <p className="field-hint">{tc.loading}</p>}

      <ul className="settings-card connectors">
        {(catalog?.servers ?? []).map((server) => {
          const state = checks[server.name];
          return (
            <li key={server.name} className="connector">
              <div className="settings-row">
                <div className="settings-row-text">
                  <strong className="connector-name">{server.name}</strong>
                  <span>{server.builtIn ? `${server.description[lang]} ${tc.builtIn}` : server.description[lang]}</span>
                  {!server.builtIn && <code className="connector-command">{[server.command, ...server.args].join(' ')}</code>}
                  {!server.builtIn && server.envNames.length > 0 && <span>{tc.envNames(server.envNames.join(', '))}</span>}
                  <span className="connector-state" data-state={state?.state ?? 'running'} role="status">
                    <i aria-hidden="true" />
                    {state === undefined || state.state === 'running'
                      ? tc.checking
                      : state.state === 'ok'
                        ? `${tc.working(state.tools.length)} · ${usedBy(server.name)}`
                        : `${errorText(t, state.code)} ${tc.failedHint}`}
                  </span>
                </div>
                <div className="settings-row-actions">
                  <button type="button" disabled={state?.state === 'running'} onClick={() => check(server.name)} aria-label={tc.testOf(server.name)}>
                    {tc.test}
                  </button>
                  <button
                    type="button"
                    disabled={bots.length === 0}
                    aria-label={tc.botsOf(server.name)}
                    onClick={() => {
                      setRowNote(null);
                      setConfirming(null);
                      setPicking({ server: server.name, chosen: new Set(bots.filter((bot) => bot.mcpServers.includes(server.name)).map((bot) => bot.id)), busy: false });
                    }}
                  >
                    {tc.bots}
                  </button>
                  {!server.builtIn && (
                    <button
                      type="button"
                      className="danger"
                      aria-label={tc.removeOf(server.name)}
                      onClick={() => {
                        setPicking(null);
                        setConfirming(server.name);
                      }}
                    >
                      {tc.remove}
                    </button>
                  )}
                </div>
              </div>
              {state?.state === 'ok' && state.tools.length > 0 && <p className="connector-tools">{tc.tools(state.tools.join(', '))}</p>}
              {picking?.server === server.name && (
                <div className="connector-panel">
                  <p>{tc.pickBots(server.name)}</p>
                  <BotPicker
                    bots={bots}
                    chosen={picking.chosen}
                    label={tc.pickBots(server.name)}
                    onToggle={(botId) => {
                      const chosen = new Set(picking.chosen);
                      if (!chosen.delete(botId)) chosen.add(botId);
                      setPicking({ ...picking, chosen });
                    }}
                  />
                  <div className="editor-actions">
                    <button type="button" disabled={picking.busy} onClick={() => void saveBots()}>
                      {t.editor.save}
                    </button>
                    <button type="button" className="secondary" disabled={picking.busy} onClick={() => setPicking(null)}>
                      {t.editor.cancel}
                    </button>
                  </div>
                </div>
              )}
              {confirming === server.name && (
                <div className="connector-panel">
                  <div className="editor-actions confirm">
                    <p>{tc.confirmRemove(server.name)}</p>
                    <button type="button" className="danger" onClick={() => void remove(server.name)}>
                      {t.editor.confirmYes}
                    </button>
                    <button type="button" className="secondary" onClick={() => setConfirming(null)}>
                      {t.editor.confirmNo}
                    </button>
                  </div>
                </div>
              )}
              {rowNote?.server === server.name && (
                <p className={rowNote.failed ? 'field-error' : 'field-hint'} role={rowNote.failed ? 'alert' : 'status'}>
                  {rowNote.text}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
