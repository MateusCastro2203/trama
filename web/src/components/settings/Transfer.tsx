import { useId, useState, type ChangeEvent } from 'react';
import { ApiError, type Api, type TransferImport, type TransferPreview } from '../../api.ts';
import { errorText, useT } from '../../i18n/index.ts';
import type { AddMcpResult, AddMcpServer } from './Connectors.tsx';

/** The core refuses more; no reason to send it. */
const MAX_FILE_CHARS = 2_000_000;

/** Hands a text to the system as a file to save: the app asks the person where. */
function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

type ConnectorState = { state: 'added' } | { state: 'adding' } | { state: 'note'; text: string };

/**
 * Bots and the person's connectors out to a file, and back. Importing creates
 * bots; a connector of the file is added by the person, one at a time, through
 * the same native box as any other.
 */
export function Transfer(props: {
  api: Pick<Api, 'getExport' | 'previewImport' | 'importBots'>;
  /** Null outside the desktop app. */
  addMcpServer: AddMcpServer | null;
  onBotsChanged: () => void | Promise<void>;
  /** Only tests change these. */
  saveFile?: (name: string, text: string) => void;
  today?: () => Date;
}) {
  const { t, lang } = useT();
  const tt = t.settings.transfer;
  const ids = useId();
  const { api, addMcpServer } = props;
  const [exported, setExported] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [preview, setPreview] = useState<TransferPreview | null>(null);
  const [connectors, setConnectors] = useState<Record<string, ConnectorState>>({});
  const [values, setValues] = useState<Record<string, string>>({});
  const [result, setResult] = useState<TransferImport | null>(null);
  const [importing, setImporting] = useState(false);

  const codeOf = (failure: unknown) => (failure instanceof ApiError ? failure.code : 'generic');

  async function exportNow() {
    setError(null);
    setExported(null);
    try {
      const file = await api.getExport();
      const day = (props.today?.() ?? new Date()).toISOString().slice(0, 10);
      (props.saveFile ?? download)(`trama-export-${day}.json`, JSON.stringify(file, null, 2));
      setExported(tt.exported(file.bots.length, file.connectors.length));
    } catch (failure) {
      setError(codeOf(failure));
    }
  }

  async function chosen(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // The same file can be chosen again after a change.
    event.target.value = '';
    if (!file) return;
    setError(null);
    setPreview(null);
    setResult(null);
    setText(null);
    setConnectors({});
    setValues({});
    try {
      const content = file.size > MAX_FILE_CHARS ? null : await file.text();
      if (content === null || content.length > MAX_FILE_CHARS) return setError('invalid_import');
      setPreview(await api.previewImport(content));
      setText(content);
    } catch (failure) {
      setError(codeOf(failure));
    }
  }

  async function addConnector(connector: TransferPreview['connectors'][number]) {
    if (addMcpServer === null) return;
    setConnectors((all) => ({ ...all, [connector.name]: { state: 'adding' } }));
    const env = Object.fromEntries(connector.envNames.map((name) => [name, values[`${connector.name}\n${name}`] ?? '']));
    const draft = { name: connector.name, description: connector.description, command: connector.command, args: connector.args, env };
    const outcome = await addMcpServer(draft, lang).catch((): AddMcpResult => ({ ok: false, error: 'failed' }));
    const next: ConnectorState = outcome.ok
      ? { state: 'added' }
      : { state: 'note', text: outcome.error === 'cancelled' ? t.settings.connectors.adding.cancelledInBox : errorText(t, outcome.error) };
    setConnectors((all) => ({ ...all, [connector.name]: next }));
  }

  async function importNow() {
    if (text === null) return;
    setImporting(true);
    setError(null);
    try {
      setResult(await api.importBots(text));
      await props.onBotsChanged();
    } catch (failure) {
      setError(codeOf(failure));
    }
    setImporting(false);
  }

  // What the core said is missing, less what was added since.
  const missingOf = (bot: TransferPreview['bots'][number]) => bot.missingConnectors.filter((name) => connectors[name]?.state !== 'added');
  const toCreate = preview?.bots.filter((bot) => !bot.exists).length ?? 0;

  return (
    <section className="settings-section" aria-label={t.settings.sectionNames.transfer}>
      <p className="settings-lead">{tt.lead}</p>

      <div className="settings-bar">
        <h2>{tt.exportTitle}</h2>
      </div>
      <div className="settings-card">
        <div className="settings-row">
          <div className="settings-row-text">
            <span>{tt.exportAbout}</span>
            {exported !== null && <span role="status">{exported}</span>}
          </div>
          <div className="settings-row-actions">
            <button type="button" onClick={() => void exportNow()}>
              {tt.export}
            </button>
          </div>
        </div>
      </div>

      <div className="settings-bar">
        <h2>{tt.importTitle}</h2>
      </div>
      <div className="settings-card">
        <div className="settings-row">
          <div className="settings-row-text">
            <span>{tt.importAbout}</span>
          </div>
          <div className="settings-row-actions">
            <input id={`${ids}-file`} className="transfer-file" type="file" accept=".json,application/json" onChange={(event) => void chosen(event)} />
            <label htmlFor={`${ids}-file`}>{tt.chooseFile}</label>
          </div>
        </div>
      </div>
      {error !== null && (
        <p className="composer-error" role="alert">
          {errorText(t, error)}
        </p>
      )}

      {preview !== null && result === null && (
        <>
          {preview.connectors.length > 0 && (
            <>
              <div className="settings-bar">
                <h2>{tt.connectors}</h2>
              </div>
              <p className="field-hint">{tt.connectorsAbout}</p>
              <div className="settings-card">
                <ul className="transfer-list">
                  {preview.connectors.map((connector) => {
                    const state = connectors[connector.name];
                    return (
                      <li key={connector.name}>
                        <strong>{connector.name}</strong>
                        <code className="connector-command">{[connector.command, ...connector.args].join(' ')}</code>
                        {connector.present ? (
                          <span>{tt.connectorPresent}</span>
                        ) : state?.state === 'added' ? (
                          <span role="status">{tt.connectorAdded}</span>
                        ) : addMcpServer === null ? (
                          <span>{t.errors.shell_only}</span>
                        ) : (
                          <>
                            {connector.envNames.length > 0 && (
                              <>
                                <span>{tt.envAbout}</span>
                                <div className="transfer-env">
                                  {connector.envNames.map((name) => {
                                    const key = `${connector.name}\n${name}`;
                                    return (
                                      <label key={name} htmlFor={`${ids}-${connector.name}-${name}`} style={{ display: 'contents' }}>
                                        <span>{name}</span>
                                        <input id={`${ids}-${connector.name}-${name}`} type="password" aria-label={name} autoComplete="off" value={values[key] ?? ''} onChange={(event) => setValues((all) => ({ ...all, [key]: event.target.value }))} />
                                      </label>
                                    );
                                  })}
                                </div>
                              </>
                            )}
                            {state?.state === 'note' && <span role="status">{state.text}</span>}
                            <button type="button" disabled={state?.state === 'adding'} onClick={() => void addConnector(connector)}>
                              {tt.addConnector}
                            </button>
                          </>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            </>
          )}

          <div className="settings-bar">
            <h2>{tt.bots}</h2>
          </div>
          {preview.bots.length === 0 ? (
            <p className="field-hint">{tt.noBots}</p>
          ) : (
            <div className="settings-card">
              <ul className="transfer-list">
                {preview.bots.map((bot) => (
                  <li key={bot.name}>
                    <strong>{bot.name}</strong>
                    <span>{bot.exists ? tt.botExists : missingOf(bot).length > 0 ? tt.botMissing(missingOf(bot).join(', '), missingOf(bot).length) : tt.botNew}</span>
                    {!bot.exists && (
                      <>
                        <span>{[...bot.connectors, ...bot.internalTools].length > 0 ? tt.botUses([...bot.connectors, ...bot.internalTools].join(', ')) : tt.botUsesNothing}</span>
                        <span>{bot.asksFirst.length > 0 ? tt.botAsks(bot.asksFirst.join(', ')) : tt.botAsksNothing}</span>
                        {bot.instructions === '' ? (
                          <span>{tt.botNoInstructions}</span>
                        ) : (
                          <>
                            <span>{tt.botInstructions}</span>
                            <pre className="transfer-instructions">{bot.instructions}</pre>
                          </>
                        )}
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {preview.bots.length > 0 && toCreate === 0 && <p className="field-hint">{tt.nothingToImport}</p>}
          {toCreate > 0 && (
            <div className="editor-actions">
              <button type="button" disabled={importing} onClick={() => void importNow()}>
                {tt.importBots(toCreate)}
              </button>
            </div>
          )}
        </>
      )}

      {result !== null && (
        <div className="settings-card padded" role="status">
          <p>{tt.created(result.created.length)}</p>
          {result.notCreated.length > 0 && <p>{tt.notCreated(result.notCreated.join(', '))}</p>}
          {result.refused.map((item) => (
            <p key={item.name}>{tt.refused(item.name, item.field)}</p>
          ))}
          {result.changed.flatMap((item) => [
            item.missingConnectors.length > 0 ? <p key={`${item.name}-c`}>{tt.changedConnectors(item.name, item.missingConnectors.join(', '), item.missingConnectors.length)}</p> : null,
            item.modelReplaced !== null ? <p key={`${item.name}-m`}>{tt.changedModel(item.name, item.modelReplaced)}</p> : null,
          ])}
        </div>
      )}
    </section>
  );
}
