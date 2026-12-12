import type { BotConfig } from '../../../src/harness/harness.ts';
import { useState } from 'react';
import { ApiError, type ConnectionStatus, type TeamInstall } from '../api.ts';
import { errorText, useT, type Lang } from '../i18n/index.ts';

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
}) {
  const { t, lang, setLang } = useT();
  const [adding, setAdding] = useState(false);
  const [teamNote, setTeamNote] = useState<{ text: string; failed: boolean } | null>(null);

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
      <div className="brand">{t.appName}</div>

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
                  <span className="avatar" aria-hidden="true">
                    {bot.name.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="bot-name">{bot.name}</span>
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
    </aside>
  );
}
