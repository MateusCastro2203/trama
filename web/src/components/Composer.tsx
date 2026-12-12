import { useEffect, useRef, useState } from 'react';
import { resolveAddressee } from '../../../src/harness/address.ts';
import { ApiError } from '../api.ts';
import { errorText, useT } from '../i18n/index.ts';

export function Composer(props: {
  botName: string;
  draft: string;
  onDraftChange: (text: string) => void;
  activeTurnId: string | null;
  onSend: (text: string) => Promise<void>;
  onCancel: (turnId: string) => Promise<void>;
  /** In a conversation with several bots: who can be named. Each gets a button that puts the mention in. */
  mentions?: { id: string; name: string }[];
  /** Nobody is left to answer: the conversation can only be read. */
  readOnly?: boolean;
}) {
  const { t } = useT();
  const [sending, setSending] = useState(false);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const busy = props.activeTurnId !== null;

  useEffect(() => {
    field.current?.focus();
  }, []);

  async function submit() {
    const text = props.draft;
    if (text.trim() === '' || sending || busy) return;
    setSending(true);
    setErrorCode(null);
    try {
      await props.onSend(text);
      // Cleared only after the core accepted it: a failed send keeps the text.
      props.onDraftChange('');
    } catch (error) {
      setErrorCode(error instanceof ApiError ? error.code : 'generic');
    } finally {
      setSending(false);
      field.current?.focus();
    }
  }

  /** Puts `@name` at the start of the draft, in place of a mention that is already there. */
  function mention(name: string) {
    const members = props.mentions ?? [];
    const now = resolveAddressee(props.draft, members, '');
    // The same rule the core uses, so what the button replaces is what the core would read as a mention.
    const rest = 'error' in now ? (now.error === 'empty_message' ? '' : props.draft) : now.text;
    props.onDraftChange(`@${name} ${rest}`);
    if (errorCode) setErrorCode(null);
    field.current?.focus();
  }

  async function stop() {
    if (!props.activeTurnId) return;
    try {
      await props.onCancel(props.activeTurnId);
    } catch (error) {
      setErrorCode(error instanceof ApiError ? error.code : 'generic');
    }
  }

  if (props.readOnly) return <p className="notice composer-closed">{t.threadNoBots}</p>;

  const placeholder = props.mentions ? t.groupPlaceholder(props.botName) : t.messagePlaceholder(props.botName);

  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {errorCode && (
        <p className="composer-error" role="alert">
          {errorText(t, errorCode)}
        </p>
      )}
      {props.mentions && props.mentions.length > 0 && (
        <div className="mentions" role="group" aria-label={t.mentions}>
          {props.mentions.map((member) => (
            <button key={member.id} type="button" className="mention" aria-label={t.mention(member.name)} onClick={() => mention(member.name)}>
              @{member.name}
            </button>
          ))}
        </div>
      )}
      <div className="composer-row">
        <textarea
          id="message"
          ref={field}
          rows={1}
          value={props.draft}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(e) => {
            props.onDraftChange(e.target.value);
            if (errorCode) setErrorCode(null);
          }}
          onKeyDown={(e) => {
            // isComposing: Enter that confirms an IME candidate must not send.
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        {busy ? (
          <button type="button" className="stop" onClick={() => void stop()}>
            {t.stop}
          </button>
        ) : (
          <button type="submit" disabled={sending || props.draft.trim() === ''}>
            {t.send}
          </button>
        )}
      </div>
      <p className="hint">{t.sendHint}</p>
    </form>
  );
}
