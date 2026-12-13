import { useEffect, useId, useState, type FormEvent } from 'react';
import { ApiError, type Api, type ProfileData } from '../../api.ts';
import { errorText, useT } from '../../i18n/index.ts';

const TEXTS = ['name', 'about', 'rules'] as const;
const LIMITS = { approvalMinutes: 60, toolMinutes: 15, scheduledRunsPerDay: 200 } as const;
type Limit = keyof typeof LIMITS;
type Field = keyof ProfileData;
type Draft = { name: string; about: string; rules: string; approvalMinutes: string; toolMinutes: string; scheduledRunsPerDay: string };

const draftOf = (profile: ProfileData): Draft => ({ ...profile, approvalMinutes: String(profile.approvalMinutes), toolMinutes: String(profile.toolMinutes), scheduledRunsPerDay: String(profile.scheduledRunsPerDay) });
/** A whole number from 1 to `max`, or null. */
const minutes = (text: string, max: number) => (/^[0-9]{1,3}$/.test(text) && Number(text) >= 1 && Number(text) <= max ? Number(text) : null);

/**
 * What every bot knows about the person, the rules they all follow, and three
 * limits. Saved on request, not as you type: a change to the texts makes each
 * bot start a new engine session.
 */
export function You(props: { api: Pick<Api, 'getProfile' | 'saveProfile'> }) {
  const { t } = useT();
  const ty = t.settings.you;
  const ids = useId();
  const { api } = props;
  const [stored, setStored] = useState<ProfileData | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<Field | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let current = true;
    api.getProfile().then(
      (profile) => {
        if (!current) return;
        setStored(profile);
        setDraft(draftOf(profile));
      },
      (error: unknown) => current && setLoadError(error instanceof ApiError ? error.code : 'generic'),
    );
    return () => {
      current = false;
    };
  }, [api]);

  if (loadError !== null) {
    return (
      <section className="settings-section" aria-label={t.settings.sectionNames.you}>
        <p className="composer-error" role="alert">
          {errorText(t, loadError)}
        </p>
      </section>
    );
  }
  if (stored === null || draft === null) {
    return (
      <section className="settings-section" aria-label={t.settings.sectionNames.you}>
        <p className="field-hint">{ty.loading}</p>
      </section>
    );
  }

  const was = draftOf(stored);
  const changed = (Object.keys(was) as Field[]).filter((key) => draft[key] !== was[key]);
  const textChanged = TEXTS.some((key) => changed.includes(key));
  const set = (key: Field, value: string) => {
    setDraft({ ...draft, [key]: value });
    setFieldError(null);
    setNotice(null);
    setSaved(false);
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (draft === null || changed.length === 0) return;
    const patch: Partial<ProfileData> = {};
    for (const key of changed) {
      if (key in LIMITS) {
        const limited = key as Limit;
        const value = minutes(draft[limited], LIMITS[limited]);
        if (value === null) return setFieldError(key);
        patch[limited] = value;
      } else {
        const text = key as (typeof TEXTS)[number];
        patch[text] = draft[text];
      }
    }
    setSaving(true);
    try {
      const next = await api.saveProfile(patch);
      setStored(next);
      setDraft(draftOf(next));
      setSaved(true);
    } catch (error) {
      const field = error instanceof ApiError && error.code === 'invalid_profile' ? (Object.keys(was) as Field[]).find((key) => key === error.field) : undefined;
      if (field) setFieldError(field);
      else setNotice(error instanceof ApiError ? error.code : 'generic');
    }
    setSaving(false);
  }

  const invalid = (key: Field) => (fieldError === key ? { 'aria-invalid': true as const, 'aria-describedby': `${ids}-${key}-error` } : {});
  const errorFor = (key: Field) =>
    fieldError === key ? (
      <p className="field-error" role="alert" id={`${ids}-${key}-error`}>
        {ty.fieldErrors[key]}
      </p>
    ) : null;
  const limit = (key: Limit, title: string, hint: string, unit: string = ty.minutes) => (
    <div className="settings-row">
      <div className="settings-row-text">
        <label htmlFor={`${ids}-${key}`}>
          <strong>{title}</strong>
        </label>
        <span>{hint}</span>
        {errorFor(key)}
      </div>
      <span className="settings-minutes">
        <input id={`${ids}-${key}`} type="text" inputMode="numeric" value={draft[key]} maxLength={3} {...invalid(key)} onChange={(event) => set(key, event.target.value)} />
        {unit}
      </span>
    </div>
  );

  return (
    <form className="settings-section" aria-label={t.settings.sectionNames.you} onSubmit={(event) => void submit(event)}>
      <p className="settings-lead">{ty.lead}</p>

      <div className="settings-bar">
        <h2>{ty.aboutYou}</h2>
      </div>
      <div className="settings-card padded">
        <label htmlFor={`${ids}-name`}>{ty.name}</label>
        <input id={`${ids}-name`} type="text" value={draft.name} maxLength={80} {...invalid('name')} onChange={(event) => set('name', event.target.value)} />
        {errorFor('name')}

        <label htmlFor={`${ids}-about`}>{ty.about}</label>
        <textarea id={`${ids}-about`} value={draft.about} maxLength={2000} placeholder={ty.aboutPlaceholder} {...invalid('about')} onChange={(event) => set('about', event.target.value)} />
        <p className="field-hint">{ty.chars(draft.about.length, 2000)}</p>
        {errorFor('about')}

        <label htmlFor={`${ids}-rules`}>{ty.rules}</label>
        <textarea id={`${ids}-rules`} value={draft.rules} maxLength={4000} placeholder={ty.rulesPlaceholder} {...invalid('rules')} onChange={(event) => set('rules', event.target.value)} />
        <p className="field-hint">{ty.chars(draft.rules.length, 4000)}</p>
        {errorFor('rules')}
        <p className="field-hint">{ty.rulesHint}</p>
      </div>

      <div className="settings-bar">
        <h2>{ty.limits}</h2>
      </div>
      <div className="settings-card">
        {limit('approvalMinutes', ty.approvalMinutes, ty.approvalHint)}
        {limit('toolMinutes', ty.toolMinutes, ty.toolHint)}
        {limit('scheduledRunsPerDay', ty.scheduledRunsPerDay, ty.scheduledRunsHint, ty.runs)}
      </div>

      {textChanged && (
        <p className="field-hint" role="status">
          {ty.newSessionWarning}
        </p>
      )}
      {notice !== null && (
        <p className="composer-error" role="alert">
          {errorText(t, notice)}
        </p>
      )}
      <div className="editor-actions">
        <button type="submit" disabled={saving || changed.length === 0}>
          {ty.save}
        </button>
        {saved && (
          <span className="field-hint" role="status">
            {ty.saved}
          </span>
        )}
      </div>
    </form>
  );
}
