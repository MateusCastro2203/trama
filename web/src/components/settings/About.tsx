import { useT } from '../../i18n/index.ts';

/** What leaves this computer and what stays. Text only. */
export function About() {
  const { t } = useT();
  const ta = t.settings.about;
  return (
    <section className="settings-section" aria-label={t.settings.sectionNames.about}>
      <p className="settings-lead">{ta.lead}</p>
      <div className="settings-card">
        {ta.rows.map((row) => (
          <div key={row.title} className="settings-row">
            <div className="settings-row-text">
              <strong>{row.title}</strong>
              <span>{row.text}</span>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
