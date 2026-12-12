import type { ThreadState } from '../../../src/core/fold.ts';
import type { BotConfig } from '../../../src/harness/harness.ts';
import { avatarOf } from '../../../src/registry/avatars.ts';
import { useState } from 'react';
import { ApiError, type ConnectionStatus, type TeamInstall, type ThreadConfig } from '../api.ts';
import { errorText, useT, type Lang } from '../i18n/index.ts';
import { previewOf, shortTime, type Preview } from '../preview.ts';
import { Avatar, GroupAvatar } from './Avatar.tsx';
import { BlackHole, Mark } from './BlackHole.tsx';

const LANGS: Lang[] = ['pt', 'en'];

export function Sidebar(props: {
  bots: BotConfig[];
  selectedId: string | null;
  activeBotIds: ReadonlySet<string>;
  status: ConnectionStatus;
  /** False while the bot list has not arrived yet. */
  loaded: boolean;
  onSelect: (botId: string) => void;
  onNew: () => void;
  /** Creates the example team and reloads the list. */
  onAddTeam: () => Promise<Pick<TeamInstall, 'created' | 'existing' | 'notCreated'> & { stale?: string[] }>;
  /** The conversations with several bots. */
  groups?: ThreadConfig[];
  selectedThreadId?: string | null;
  activeThreadIds?: ReadonlySet<string>;
  onSelectThread?: (threadId: string) => void;
  onNewThread?: () => void;
  /** Every conversation the window has loaded, by thread id: where the last line and its time come from. */
  threads?: Record<string, ThreadState>;
  /** Opens the settings (connectors). Without it the button is not shown. */
  onSettings?: () => void;
  settingsOpen?: boolean;
  /** Only tests change this. */
  now?: Date;
}) {
  const { t, lang, setLang } = useT();
  const [adding, setAdding] = useState(false);
  const [teamNote, setTeamNote] = useState<{ text: string; failed: boolean } | null>(null);
  const now = props.now ?? new Date();
  const nameOf = (botId: string | null) => props.bots.find((bot) => bot.id === botId)?.name ?? botId ?? '';
  const preview = (threadId: string, group: boolean): Preview | null => {
    const thread = props.threads?.[threadId];
    return thread ? previewOf(thread, nameOf, t, group) : null;
  };
  /** Name, time, last line: the same three lines for a bot and for a conversation with several. */
  const label = (name: string, last: Preview | null) => (
    <span className="bot-text">
      <span className="bot-row">
        <span className="bot-name">{name}</span>
        {last !== null && shortTime(last.at, now, t, lang) !== '' && <span className="bot-time">{shortTime(last.at, now, t, lang)}</span>}
      </span>
      {last !== null && <span className="bot-last">{last.text}</span>}
    </span>
  );

  function addTeam() {
    if (adding) return;
    setAdding(true);
    setTeamNote(null);
    props.onAddTeam().then(
      (result) => {
        const names = (list: string[]) => list.join(', ');
        const parts = [
          result.created.length > 0 ? t.team.created(names(result.created.map((bot) => bot.name))) : null,
          result.existing.length > 0 ? t.team.existing(names(result.existing)) : null,
          result.notCreated.length > 0 ? t.team.notCreated(names(result.notCreated)) : null,
          result.stale && result.stale.length > 0 ? t.team.stale(names(result.stale)) : null,
        ];
        setTeamNote({ text: parts.filter((part) => part !== null).join(' '), failed: false });
        setAdding(false);
      },
      (failure: unknown) => {
        setTeamNote({ text: errorText(t, failure instanceof ApiError ? failure.code : 'generic'), failed: true });
        setAdding(false);
      },
    );
  }

  return (
    <aside className="sidebar">
      <BlackHole className="side-art" />
      <div className="brand">
        <Mark />
        {t.appName}
      </div>

      <nav aria-label={t.bots}>
        <h2>{t.bots}</h2>
        {props.bots.length === 0 ? (
          <p className="muted">{props.loaded ? t.noBots : t.loadingBots}</p>
        ) : (
          <ul>
            {props.bots.map((bot) => (
              <li key={bot.id}>
                <button
                  type="button"
                  className="bot"
                  aria-current={bot.id === props.selectedId ? 'true' : undefined}
                  onClick={() => props.onSelect(bot.id)}
                >
                  <Avatar kind={avatarOf(bot)} />
                  {label(bot.name, preview(`dm-${bot.id}`, false))}
                  {props.activeBotIds.has(bot.id) && (
                    <span className="pulse" role="status" aria-label={t.working} title={t.working} />
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
        {props.loaded && (
          <>
            <button type="button" className="new-bot" onClick={props.onNew}>
              + {t.newBot}
            </button>
            <button type="button" className="new-bot" disabled={adding} onClick={addTeam}>
              + {t.addTeam}
            </button>
          </>
        )}
        {teamNote !== null && (
          <p className="team-note" role={teamNote.failed ? 'alert' : 'status'}>
            {teamNote.text}
          </p>
        )}
      </nav>

      {props.loaded && (
        <nav aria-label={t.threads}>
          <h2>{t.threads}</h2>
          {(props.groups ?? []).length > 0 && (
            <ul>
              {(props.groups ?? []).map((group) => (
                <li key={group.id}>
                  <button
                    type="button"
                    className="bot"
                    aria-current={group.id === props.selectedThreadId ? 'true' : undefined}
                    onClick={() => props.onSelectThread?.(group.id)}
                  >
                    <GroupAvatar />
                    {label(group.title, preview(group.id, true))}
                    {props.activeThreadIds?.has(group.id) && (
                      <span className="pulse" role="status" aria-label={t.working} title={t.working} />
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {/* A conversation needs at least one bot in it. */}
          {props.bots.length > 0 && (
            <button type="button" className="new-bot" onClick={() => props.onNewThread?.()}>
              + {t.newThread}
            </button>
          )}
        </nav>
      )}

      <div className="side-bottom">
        {props.onSettings && (
          <button type="button" className="new-bot settings-open" aria-current={props.settingsOpen ? 'true' : undefined} onClick={props.onSettings}>
            {t.settings.open}
          </button>
        )}
      <footer>
        <div className="connection" data-status={props.status} role="status">
          <span className="dot" aria-hidden="true" />
          {t.status[props.status]}
        </div>
        <div className="lang" role="group" aria-label={t.language}>
          {LANGS.map((code) => (
            <button key={code} type="button" aria-pressed={lang === code} onClick={() => setLang(code)}>
              {code.toUpperCase()}
            </button>
          ))}
        </div>
      </footer>
      </div>
    </aside>
  );
}
