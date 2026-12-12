import { useId } from 'react';
import { useT } from '../../i18n/index.ts';
import { usePrefs, type ChatWidth, type TextSize } from '../../prefs.ts';
import { Switch } from './General.tsx';

const SIZES: TextSize[] = ['small', 'normal', 'large'];
const WIDTHS: ChatWidth[] = ['narrow', 'normal', 'wide'];

/** How the conversation looks: tool calls, text size, width. The window stays dark. */
export function Appearance() {
  const { t } = useT();
  const ta = t.settings.appearance;
  const { prefs, setPrefs } = usePrefs();
  const ids = useId();

  return (
    <section className="settings-section" aria-label={t.settings.sectionNames.appearance}>
      <p className="settings-lead">{ta.lead}</p>

      <div className="settings-bar">
        <h2>{ta.conversation}</h2>
      </div>
      <div className="settings-card">
        <div className="settings-row">
          <div className="settings-row-text">
            <strong>{ta.showTools}</strong>
            <span>{ta.showToolsHint}</span>
          </div>
          <Switch label={ta.showTools} on={prefs.showTools} onChange={(showTools) => setPrefs({ showTools })} />
        </div>
        <div className="settings-row">
          <label className="settings-row-text" htmlFor={`${ids}-size`}>
            <strong>{ta.textSize}</strong>
          </label>
          <select id={`${ids}-size`} value={prefs.textSize} onChange={(event) => setPrefs({ textSize: event.target.value as TextSize })}>
            {SIZES.map((size) => (
              <option key={size} value={size}>
                {ta.sizes[size]}
              </option>
            ))}
          </select>
        </div>
        <div className="settings-row">
          <label className="settings-row-text" htmlFor={`${ids}-width`}>
            <strong>{ta.chatWidth}</strong>
          </label>
          <select id={`${ids}-width`} value={prefs.chatWidth} onChange={(event) => setPrefs({ chatWidth: event.target.value as ChatWidth })}>
            {WIDTHS.map((width) => (
              <option key={width} value={width}>
                {ta.widths[width]}
              </option>
            ))}
          </select>
        </div>
      </div>
      <p className="field-hint">{ta.darkOnly}</p>
    </section>
  );
}
