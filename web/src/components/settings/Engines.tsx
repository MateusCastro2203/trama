import { useEffect, useState } from 'react';
import type { BotConfig } from '../../../../src/harness/harness.ts';
import { ApiError, type Api, type EngineInfo, type ModelTable } from '../../api.ts';
import { errorText, useT } from '../../i18n/index.ts';

/** How an engine is called on screen, and where a person gets it. An engine not listed here shows its id. */
const KNOWN: Record<string, { name: string; install: string }> = {
  claude: { name: 'Claude Code', install: 'https://claude.com/claude-code' },
};
/** Engines that exist for the tests only. */
const TEST_ENGINES = new Set(['fake']);

/**
 * The engines the bots run on: whether each is installed and logged in, and
 * what to do when it is not. Login is the engine's own, with the person's
 * subscription: nothing here takes a key.
 */
export function Engines(props: { api: Pick<Api, 'listEngines' | 'listModels' | 'modelsFile'>; bots: BotConfig[] }) {
  const { t } = useT();
  const te = t.settings.engines;
  const { api, bots } = props;
  const [engines, setEngines] = useState<EngineInfo[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkedNow, setCheckedNow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [table, setTable] = useState<ModelTable | null | 'missing'>(null);
  const [file, setFile] = useState<string | null>(null);

  async function check(fresh: boolean) {
    setChecking(true);
    setCheckedNow(false);
    setError(null);
    try {
      setEngines(await api.listEngines(fresh));
      setCheckedNow(fresh);
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.code : 'generic');
    }
    setChecking(false);
  }
  useEffect(() => {
    let current = true;
    void check(false);
    api.listModels().then(
      (loaded) => current && setTable(loaded),
      () => current && setTable('missing'),
    );
    api.modelsFile().then(
      (path) => current && setFile(path),
      () => {},
    );
    return () => {
      current = false;
    };
    // Read once when the section opens; "check again" reads on request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  const shown = (engines ?? []).filter((engine) => !TEST_ENGINES.has(engine.id));

  return (
    <section className="settings-section" aria-label={t.settings.sectionNames.engines}>
      <p className="settings-lead">{te.lead}</p>

      <div className="settings-bar">
        <h2>{te.listTitle}</h2>
        {checkedNow && (
          <span className="field-hint" role="status">
            {te.checkedNow}
          </span>
        )}
        <button type="button" className="quiet" disabled={checking} onClick={() => void check(true)}>
          {checking && engines !== null ? te.checking : te.checkAgain}
        </button>
      </div>
      {error !== null && (
        <p className="composer-error" role="alert">
          {errorText(t, error)}
        </p>
      )}
      {engines === null && error === null && <p className="field-hint">{te.checking}</p>}

      <ul className="settings-card">
        {shown.map((engine) => {
          const known = KNOWN[engine.id];
          // A bot on a fixed model names its engine there; one on automatic may be sent to any engine it allows, and an empty list allows all.
          const users = bots.filter((bot) => (bot.model === 'auto' ? bot.allowedEngines.length === 0 || bot.allowedEngines.includes(engine.id) : bot.model.startsWith(`${engine.id}/`))).length;
          const state = !engine.installed ? 'missing' : engine.loggedIn ? 'ok' : 'failed';
          return (
            <li key={engine.id} className="settings-row">
              <div className="settings-row-text">
                <strong className="engine-name">{known?.name ?? engine.id}</strong>
                <span className="connector-state" data-state={state} role="status">
                  <i aria-hidden="true" />
                  {state === 'ok' ? `${te.ready} · ${te.botCount(users)}` : state === 'failed' ? te.needsLogin : te.notInstalled}
                </span>
                {engine.version !== undefined && <code className="engine-version">{engine.version}</code>}
                {state === 'ok' && <span>{te.switchAccount}</span>}
                {state === 'failed' && <span>{te.howToLogin}</span>}
                {state === 'missing' && (
                  <span>
                    {te.howToInstall}{' '}
                    {known && (
                      <a href={known.install} target="_blank" rel="noopener noreferrer">
                        {te.installLink}
                      </a>
                    )}
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <p className="field-hint">{te.noKey}</p>

      <div className="settings-bar">
        <h2>{te.routerTitle}</h2>
      </div>
      <div className="settings-card">
        <div className="settings-row">
          <div className="settings-row-text">
            <strong>{te.tableTitle}</strong>
            <span>{te.tableAbout}</span>
            {table === 'missing' && <span>{te.tableMissing}</span>}
            {table !== null && table !== 'missing' && (
              <>
                <span>{te.tableModels(table.models.length)}</span>
                <code className="connector-command">{table.models.map((entry) => entry.model).join(', ')}</code>
              </>
            )}
            {file !== null && (
              <>
                <span>{te.tableFile}</span>
                <code className="connector-command">{file}</code>
                <span>{te.tableEdit}</span>
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
