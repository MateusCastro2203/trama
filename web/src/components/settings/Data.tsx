import { useEffect, useState } from 'react';
import { ApiError, type Api, type DataInfo } from '../../api.ts';
import { errorText, useT, type Lang } from '../../i18n/index.ts';
import type { RevealTarget, ShellExtras } from './General.tsx';

/** Decimal units, as Finder shows them. Under a megabyte it is whole kilobytes, rounded up to at least 1 when there is anything. */
export function formatBytes(bytes: number, lang: Lang): string {
  const one = (value: number) => value.toLocaleString(lang === 'pt' ? 'pt-BR' : 'en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  if (bytes >= 1e9) return `${one(bytes / 1e9)} GB`;
  if (bytes >= 999_500) return `${one(bytes / 1e6)} MB`;
  return `${bytes === 0 ? 0 : Math.max(1, Math.round(bytes / 1000))} KB`;
}

/** Where everything is kept, how much there is, and the conversations left from bots that are gone. */
export function Data(props: { api: Pick<Api, 'getData' | 'removeOrphans'>; shell: ShellExtras | null }) {
  const { t, lang } = useT();
  const td = t.settings.data;
  const { api, shell } = props;
  const [data, setData] = useState<DataInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removed, setRemoved] = useState<{ count: number; bytes: number } | null>(null);
  const [revealFailed, setRevealFailed] = useState(false);

  const codeOf = (failure: unknown) => (failure instanceof ApiError ? failure.code : 'generic');
  const load = () => api.getData().then(setData, (failure: unknown) => setError(codeOf(failure)));
  useEffect(() => {
    void load();
    // Read once when the section opens, and again after a delete.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  async function reveal(target: RevealTarget) {
    if (shell === null) return;
    setRevealFailed(false);
    const result = await shell.reveal(target).catch(() => ({ ok: false }));
    if (!result.ok) setRevealFailed(true);
  }

  async function remove() {
    setRemoving(true);
    setError(null);
    try {
      const result = await api.removeOrphans();
      setRemoved({ count: result.removed.length, bytes: result.bytes });
      await load();
    } catch (failure) {
      setError(codeOf(failure));
    }
    setConfirming(false);
    setRemoving(false);
  }

  const button = (target: RevealTarget, label: string) =>
    shell !== null && (
      <div className="settings-row-actions">
        <button type="button" onClick={() => void reveal(target)}>
          {label}
        </button>
      </div>
    );

  return (
    <section className="settings-section" aria-label={t.settings.sectionNames.data}>
      <p className="settings-lead">{td.lead}</p>
      {error !== null && (
        <p className="composer-error" role="alert">
          {errorText(t, error)}
        </p>
      )}
      {data === null && error === null && <p className="field-hint">{td.loading}</p>}

      {data !== null && (
        <>
          <div className="settings-bar">
            <h2>{td.where}</h2>
          </div>
          <div className="settings-card">
            <div className="settings-row">
              <div className="settings-row-text">
                <strong>{td.folder}</strong>
                <span>{td.folderAbout}</span>
                <code className="connector-command">{data.home}</code>
              </div>
              {button('home', td.openFolder)}
            </div>
            {data.modelsFile !== null && (
              <div className="settings-row">
                <div className="settings-row-text">
                  <strong>{td.models}</strong>
                  <span>{td.modelsAbout}</span>
                </div>
                {button('models', td.showFile)}
              </div>
            )}
            <div className="settings-row">
              <div className="settings-row-text">
                <strong>{td.log}</strong>
                <span>{td.logAbout}</span>
              </div>
              {button('log', td.showFile)}
            </div>
          </div>
          {revealFailed && (
            <p className="field-error" role="alert">
              {td.revealFailed}
            </p>
          )}

          <div className="settings-bar">
            <h2>{td.conversations}</h2>
          </div>
          <div className="settings-card">
            <div className="settings-row">
              <div className="settings-row-text">
                <strong>{td.threads}</strong>
                <span>{td.threadsCount(data.threads.count, formatBytes(data.threads.bytes, lang))}</span>
              </div>
            </div>
            <div className="settings-row">
              <div className="settings-row-text">
                <strong>{td.orphans}</strong>
                <span>{td.orphansAbout}</span>
                <span>{data.orphans.count === 0 ? td.noOrphans : td.orphansCount(data.orphans.count, formatBytes(data.orphans.bytes, lang))}</span>
              </div>
              {data.orphans.count > 0 && !confirming && (
                <div className="settings-row-actions">
                  <button
                    type="button"
                    className="danger"
                    onClick={() => {
                      setRemoved(null);
                      setConfirming(true);
                    }}
                  >
                    {td.remove}
                  </button>
                </div>
              )}
            </div>
          </div>
          {confirming && (
            <div className="editor-actions confirm">
              <p>{td.confirmRemove(data.orphans.count)}</p>
              <button type="button" className="danger" disabled={removing} onClick={() => void remove()}>
                {t.editor.confirmYes}
              </button>
              <button type="button" className="secondary" disabled={removing} onClick={() => setConfirming(false)}>
                {t.editor.confirmNo}
              </button>
            </div>
          )}
          {removed !== null && (
            <p className="field-hint" role="status">
              {td.removed(removed.count, formatBytes(removed.bytes, lang))}
            </p>
          )}
        </>
      )}
    </section>
  );
}
