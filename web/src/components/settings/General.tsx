import { useEffect, useId, useState } from 'react';
import { useT, type Lang } from '../../i18n/index.ts';
import { usePrefs, type SendKey } from '../../prefs.ts';

/** What only the desktop shell can do for the page. */
export type RevealTarget = 'home' | 'models' | 'log';
export type ShellExtras = {
  /** Opens the data folder, or shows the model table or the log in its folder. A name, never a path. */
  reveal: (target: RevealTarget) => Promise<{ ok: boolean }>;
  notify: (notice: { title: string; body: string }) => unknown;
  getOpenAtLogin: () => Promise<{ supported: boolean; enabled: boolean }>;
  setOpenAtLogin: (enabled: boolean) => Promise<{ supported: boolean; enabled: boolean }>;
};

export function Switch(props: { label: string; on: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return <button type="button" role="switch" className="switch" aria-label={props.label} aria-checked={props.on} disabled={props.disabled} onClick={() => props.onChange(!props.on)} />;
}

/** Language, the key that sends, notices, opening at login. */
export function General(props: { shell: ShellExtras | null }) {
  const { t, lang, setLang } = useT();
  const tg = t.settings.general;
  const { prefs, setPrefs } = usePrefs();
  const ids = useId();
  const { shell } = props;
  const [login, setLogin] = useState<{ supported: boolean; enabled: boolean } | null>(null);

  useEffect(() => {
    if (shell === null) return;
    let current = true;
    shell.getOpenAtLogin().then(
      (state) => current && setLogin(state),
      () => current && setLogin({ supported: false, enabled: false }),
    );
    return () => {
      current = false;
    };
  }, [shell]);

  return (
    <section className="settings-section" aria-label={t.settings.sectionNames.general}>
      <p className="settings-lead">{tg.lead}</p>

      <div className="settings-bar">
        <h2>{tg.typing}</h2>
      </div>
      <div className="settings-card">
        <div className="settings-row">
          <label className="settings-row-text" htmlFor={`${ids}-lang`}>
            <strong>{tg.language}</strong>
          </label>
          <select id={`${ids}-lang`} value={lang} onChange={(event) => setLang(event.target.value as Lang)}>
            <option value="pt">Português</option>
            <option value="en">English</option>
          </select>
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <label htmlFor={`${ids}-send`}>
              <strong>{tg.sendKey}</strong>
            </label>
            <span>{tg.sendKeyHint[prefs.sendKey]}</span>
          </div>
          <select id={`${ids}-send`} value={prefs.sendKey} onChange={(event) => setPrefs({ sendKey: event.target.value as SendKey })}>
            <option value="enter">Enter</option>
            <option value="mod-enter">{tg.modEnter}</option>
          </select>
        </div>
      </div>

      <div className="settings-bar">
        <h2>{tg.notices}</h2>
      </div>
      <div className="settings-card">
        <div className="settings-row">
          <div className="settings-row-text">
            <strong>{tg.notify}</strong>
            <span>{tg.notifyHint}</span>
            {shell === null && <span>{tg.appOnly}</span>}
          </div>
          <Switch label={tg.notify} on={shell !== null && prefs.notify} disabled={shell === null} onChange={(notify) => setPrefs({ notify })} />
        </div>
      </div>

      <div className="settings-bar">
        <h2>{tg.startup}</h2>
      </div>
      <div className="settings-card">
        <div className="settings-row">
          <div className="settings-row-text">
            <strong>{tg.openAtLogin}</strong>
            {shell === null && <span>{tg.appOnly}</span>}
            {login !== null && !login.supported && <span>{tg.installedOnly}</span>}
          </div>
          <Switch
            label={tg.openAtLogin}
            on={login?.enabled === true}
            disabled={shell === null || login === null || !login.supported}
            onChange={(enabled) => {
              if (shell !== null) void shell.setOpenAtLogin(enabled).then(setLogin, () => {});
            }}
          />
        </div>
      </div>
    </section>
  );
}
