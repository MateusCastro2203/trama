import { useEffect, useRef, useState } from 'react';
import { resolveAddressee } from '../../../src/harness/address.ts';
import { ApiError } from '../api.ts';
import { errorText, useT } from '../i18n/index.ts';
import { sendsOn, type SendKey } from '../prefs.ts';

export function Composer(props: {
  botName: string;
  /** The key that sends; Enter when not given. */
  sendKey?: SendKey;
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
      <div className="composer-box">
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
            if (sendsOn(props.sendKey ?? 'enter', { key: e.key, shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey, isComposing: e.nativeEvent.isComposing })) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        <div className="composer-bar">
          {props.mentions && props.mentions.length > 0 && (
            <div className="mentions" role="group" aria-label={t.mentions}>
              {props.mentions.map((member) => (
                <button key={member.id} type="button" className="mention" aria-label={t.mention(member.name)} onClick={() => mention(member.name)}>
                  @{member.name}
                </button>
              ))}
            </div>
          )}
          {busy ? (
            <button type="button" className="stop" onClick={() => void stop()}>
              {t.stop}
            </button>
          ) : (
            <button type="submit" className="send" aria-label={t.send} title={t.send} disabled={sending || props.draft.trim() === ''}>
              <svg className="ico" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 19V5M6 11l6-6 6 6" />
              </svg>
            </button>
          )}
        </div>
      </div>
      <p className="hint">{props.sendKey === 'mod-enter' ? t.sendHintMod : t.sendHint}</p>
    </form>
  );
}
