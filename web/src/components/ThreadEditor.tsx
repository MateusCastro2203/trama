import { useId, useState, type FormEvent } from 'react';
import type { BotConfig } from '../../../src/harness/harness.ts';
import { ApiError, type Api, type ThreadConfig } from '../api.ts';
import { errorText, useT } from '../i18n/index.ts';

const FIELDS = ['title', 'botIds', 'defaultBotId'] as const;
type Field = (typeof FIELDS)[number];

/** Creates or edits a conversation with several bots: its title, who is in it, and who answers by default. */
export function ThreadEditor(props: {
  api: Pick<Api, 'createThread' | 'updateThread' | 'deleteThread'>;
  /** Null: a new conversation. */
  thread: ThreadConfig | null;
  bots: BotConfig[];
  onSaved: (thread: ThreadConfig) => void;
  onDeleted: () => void;
  onCancel: () => void;
}) {
  const { t } = useT();
  const te = t.threadEditor;
  const { api, thread, bots } = props;
  const ids = useId();
  const [title, setTitle] = useState(thread?.title ?? '');
  // A member that was deleted since is not offered, so it is not kept.
  const [members, setMembers] = useState<string[]>(() => (thread?.botIds ?? []).filter((id) => bots.some((bot) => bot.id === id)));
  const [chosenDefault, setChosenDefault] = useState<string | null>(thread?.defaultBotId ?? null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [fieldError, setFieldError] = useState<Field | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // In the order of the bot list, whatever order they were ticked in.
  const inside = bots.filter((bot) => members.includes(bot.id));
  /** Always one of the members: taking the default bot out moves the default to the first one left. */
  const defaultBotId = inside.some((bot) => bot.id === chosenDefault) ? chosenDefault! : (inside[0]?.id ?? '');
  const canSave = !busy && inside.length > 0 && title.trim() !== '';
  const heading = thread ? te.titleEdit(thread.title) : te.titleNew;

  function toggle(botId: string) {
    setMembers((now) => (now.includes(botId) ? now.filter((id) => id !== botId) : [...now, botId]));
    if (fieldError !== 'title') setFieldError(null);
  }

  function fail(error: unknown) {
    const field = error instanceof ApiError && error.code === 'invalid_thread' ? FIELDS.find((name) => name === error.field) : undefined;
    if (field) setFieldError(field);
    else setNotice(error instanceof ApiError ? error.code : 'generic');
    setBusy(false);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!canSave) return;
    setBusy(true);
    setFieldError(null);
    setNotice(null);
    const input = { title, botIds: inside.map((bot) => bot.id), defaultBotId };
    try {
      props.onSaved(thread ? await api.updateThread(thread.id, input) : await api.createThread(input));
    } catch (error) {
      fail(error);
    }
  }

  async function remove() {
    if (thread === null) return;
    setBusy(true);
    setNotice(null);
    try {
      await api.deleteThread(thread.id);
      props.onDeleted();
    } catch (error) {
      setConfirming(false);
      fail(error);
    }
  }

  const errorFor = (field: Field) =>
    fieldError === field ? (
      <p className="field-error" role="alert" id={`${ids}-${field}-error`}>
        {te.fieldErrors[field]}
      </p>
    ) : null;
  const invalid = (field: Field) =>
    fieldError === field ? { 'aria-invalid': true as const, 'aria-describedby': `${ids}-${field}-error` } : {};

  return (
    <form className="editor" aria-label={heading} onSubmit={(event) => void save(event)}>
      <h1>{heading}</h1>
      {notice && (
        <p className="composer-error" role="alert">
          {errorText(t, notice)}
        </p>
      )}

      <label htmlFor={`${ids}-title`}>{te.title}</label>
      <input
        id={`${ids}-title`}
        type="text"
        value={title}
        maxLength={60}
        {...invalid('title')}
        onChange={(event) => {
          setTitle(event.target.value);
          if (fieldError === 'title') setFieldError(null);
        }}
      />
      {errorFor('title')}

      <fieldset>
        <legend>{te.members}</legend>
        {bots.map((bot) => (
          <label key={bot.id} className="check">
            <input type="checkbox" checked={members.includes(bot.id)} onChange={() => toggle(bot.id)} />
            <span>{bot.name}</span>
          </label>
        ))}
      </fieldset>
      {errorFor('botIds')}

      <label htmlFor={`${ids}-default`}>{te.defaultBot}</label>
      <select
        id={`${ids}-default`}
        value={defaultBotId}
        disabled={inside.length === 0}
        {...invalid('defaultBotId')}
        onChange={(event) => setChosenDefault(event.target.value)}
      >
        {inside.map((bot) => (
          <option key={bot.id} value={bot.id}>
            {bot.name}
          </option>
        ))}
      </select>
      <p className="field-hint">{te.hint}</p>
      {errorFor('defaultBotId')}

      {confirming && thread ? (
        <div className="editor-actions confirm">
          <p>{te.confirmDelete(thread.title)}</p>
          <button type="button" className="danger" disabled={busy} onClick={() => void remove()}>
            {t.editor.confirmYes}
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={() => setConfirming(false)}>
            {t.editor.confirmNo}
          </button>
        </div>
      ) : (
        <div className="editor-actions">
          <button type="submit" disabled={!canSave}>
            {t.editor.save}
          </button>
          <button type="button" className="secondary" onClick={props.onCancel}>
            {t.editor.cancel}
          </button>
          {thread && (
            <button type="button" className="danger push" disabled={busy} onClick={() => setConfirming(true)}>
              {t.editor.delete}
            </button>
          )}
        </div>
      )}
    </form>
  );
}
