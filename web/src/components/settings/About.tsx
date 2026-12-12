import { useEffect, useState } from 'react';
import type { Api } from '../../api.ts';
import { useT } from '../../i18n/index.ts';

/** What leaves the computer and what stays, and the app's version. */
export function About(props: { api: Pick<Api, 'getAbout'> }) {
  const { t } = useT();
  const ta = t.settings.about;
  const { api } = props;
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    // A version that cannot be read is simply not shown: nothing here depends on it.
    Promise.resolve()
      .then(() => api.getAbout())
      .then(
        (about) => current && setVersion(about.version),
        () => {},
      );
    return () => {
      current = false;
    };
  }, [api]);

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
      {version !== null && <p className="field-hint">{ta.version(version)}</p>}
    </section>
  );
}
