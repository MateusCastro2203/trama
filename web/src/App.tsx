import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { emptyThread } from '../../src/core/fold.ts';
import { avatarOf } from '../../src/registry/avatars.ts';
import type { CanonicalEvent } from '../../src/core/events.ts';
import type { ThreadState } from '../../src/core/fold.ts';
import { createApi, type ModelTable } from './api.ts';
import { Avatar, GroupAvatar } from './components/Avatar.tsx';
import { ArtDefs, BlackHole } from './components/BlackHole.tsx';
import { BotEditor } from './components/BotEditor.tsx';
import { Composer } from './components/Composer.tsx';
import { Settings } from './components/settings/Settings.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { Thread } from './components/Thread.tsx';
import { ThreadEditor } from './components/ThreadEditor.tsx';
import { readAddMcpServer, readConfig, readShellExtras } from './config.ts';
import { noticeFor, scheduleNoticeOf } from './notices.ts';
import { lookOf, usePrefs } from './prefs.ts';
import { useT } from './i18n/index.ts';
import { threadIdFor, useThreads } from './useThreads.ts';

export function App() {
  const config = useMemo(readConfig, []);
  const { t } = useT();
  if (!config) return <p className="notice">{t.missingConfig}</p>;
  return <Chat apiBase={config.apiBase} token={config.token} />;
}

function Chat(props: { apiBase: string; token: string }) {
  const api = useMemo(() => createApi(props), [props.apiBase, props.token]);
  const { t } = useT();
  const { prefs } = usePrefs();
  /** Notices and opening at login; null in a plain browser. */
  const shell = useMemo(readShellExtras, []);
  /** What the notice needs, read when an event arrives rather than when this function was made. */
  const noticeContext = useRef({ names: new Map<string, string>(), notify: prefs.notify, t });
  // The shell shows nothing while the window is in front; here only the text is chosen.
  const onLive = useCallback(
    (event: CanonicalEvent, before: ThreadState, after: ThreadState) => {
      const context = noticeContext.current;
      if (shell === null || !context.notify) return;
      const notice = noticeFor(event, before, after);
      if (notice === null) return;
      const name = (notice.botId !== null && context.names.get(notice.botId)) || context.t.settings.notices.aBot;
      shell.notify({ title: context.t.appName, body: context.t.settings.notices[notice.kind](name) });
    },
    [shell],
  );
  /** Goes up when the core says the schedules changed, or one of them ran: the Schedule section reads them again. */
  const [schedulesVersion, setSchedulesVersion] = useState(0);
  const onFrame = useCallback(
    (name: string, data?: unknown) => {
      if (name === 'schedules.changed' || name === 'schedule.run') setSchedulesVersion((version) => version + 1);
      if (name !== 'schedule.run') return;
      const context = noticeContext.current;
      const notice = scheduleNoticeOf(data);
      if (shell === null || !context.notify || notice === null) return;
      const bot = context.names.get(notice.botId) ?? context.t.settings.notices.aBot;
      shell.notify({ title: context.t.appName, body: context.t.settings.notices.scheduled[notice.outcome](bot, notice.name) });
    },
    [shell],
  );
  const { bots, groups, threads, status, loaded, reload, send, sendToThread, cancel } = useThreads(api, onLive, onFrame);
  useEffect(() => {
    noticeContext.current = { names: new Map(bots.map((bot) => [bot.id, bot.name])), notify: prefs.notify, t };
  });
  /** The editor takes the place of the conversation while open: of a bot, or of a conversation with several bots. */
  const [editing, setEditing] = useState<{ botId: string | null } | { threadId: string | null } | { settings: true } | null>(null);
  /** The shell's way to ask the person before a connector is added; null in a plain browser. */
  const addMcpServer = useMemo(readAddMcpServer, []);
  /** A conversation with several bots, when one is open instead of a bot. */
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** One draft per bot, so switching conversations never loses typed text. */
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  /** The router's model table, to say what a request cost. Missing or unreadable: totals go without cost. */
  const [table, setTable] = useState<ModelTable | null>(null);
  useEffect(() => {
    let current = true;
    api.listModels().then(
      (loadedTable) => current && setTable(loadedTable),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [api]);

  // A conversation that was deleted elsewhere is no longer in the list: the window falls back to a bot.
  const group = groups.find((item) => item.id === selectedThreadId) ?? null;
  const members = group ? bots.filter((bot) => group.botIds.includes(bot.id)) : [];
  const groupDefault = group ? (members.find((bot) => bot.id === group.defaultBotId) ?? members[0] ?? null) : null;
  const groupThread = group ? (threads[group.id] ?? emptyThread(group.id)) : null;
  const groupKey = group ? `thread:${group.id}` : '';

  const selected = group ? null : (bots.find((bot) => bot.id === selectedId) ?? bots[0] ?? null);
  const thread = selected ? (threads[threadIdFor(selected.id)] ?? emptyThread(threadIdFor(selected.id))) : null;
  const activeThreadIds = new Set(groups.filter((item) => threads[item.id]?.activeTurnId != null).map((item) => item.id));
  const activeBotIds = new Set(
    bots.filter((bot) => threads[threadIdFor(bot.id)]?.activeTurnId != null).map((bot) => bot.id),
  );

  return (
    <div className="app" {...lookOf(prefs)}>
      <ArtDefs />
      <Sidebar
        bots={bots}
        selectedId={selected?.id ?? null}
        activeBotIds={activeBotIds}
        status={status}
        loaded={loaded}
        onSelect={(botId) => {
          setSelectedId(botId);
          setSelectedThreadId(null);
          setEditing(null);
        }}
        onNew={() => setEditing({ botId: null })}
        groups={groups}
        selectedThreadId={group?.id ?? null}
        activeThreadIds={activeThreadIds}
        onSelectThread={(threadId) => {
          setSelectedThreadId(threadId);
          setEditing(null);
        }}
        onNewThread={() => setEditing({ threadId: null })}
        threads={threads}
        onSettings={() => setEditing({ settings: true })}
        settingsOpen={editing !== null && 'settings' in editing}
        onAddTeam={async () => {
          const result = await api.installExampleTeam();
          await reload();
          return result;
        }}
      />
      <main className="conversation">
        {editing && 'settings' in editing ? (
          <Settings api={api} addMcpServer={addMcpServer} shell={shell} bots={bots} onBotsChanged={reload} onClose={() => setEditing(null)} schedulesVersion={schedulesVersion} />
        ) : editing && 'threadId' in editing ? (
          <ThreadEditor
            key={editing.threadId ?? 'new-thread'}
            api={api}
            thread={groups.find((item) => item.id === editing.threadId) ?? null}
            bots={bots}
            onCancel={() => setEditing(null)}
            onSaved={(saved) => {
              setSelectedThreadId(saved.id);
              setEditing(null);
              void reload();
            }}
            onDeleted={() => {
              setSelectedThreadId(null);
              setEditing(null);
              void reload();
            }}
          />
        ) : editing ? (
          <BotEditor
            key={editing.botId ?? 'new'}
            api={api}
            bot={bots.find((bot) => bot.id === editing.botId) ?? null}
            onCancel={() => setEditing(null)}
            onSaved={(bot) => {
              setSelectedId(bot.id);
              setSelectedThreadId(null);
              setEditing(null);
              void reload();
            }}
            onDeleted={() => {
              setSelectedId(null);
              setEditing(null);
              void reload();
            }}
          />
        ) : group && groupThread ? (
          <>
            <header className="conversation-header">
              <div className="pill" title={members.map((bot) => bot.name).join(', ')}>
                <GroupAvatar size="sm" />
                <h1>{group.title}</h1>
                <span className="chip">{t.botCount(members.length)}</span>
              </div>
              <button type="button" className="edit-bot" onClick={() => setEditing({ threadId: group.id })}>
                {t.editBot}
              </button>
            </header>
            <Thread
              key={groupKey}
              bot={groupDefault}
              bots={bots}
              thread={groupThread}
              table={table}
          showTools={prefs.showTools}
              group
              title={group.title}
              onDecide={(toolId, decision) => api.decideApproval(group.id, toolId, decision)}
            />
            <Composer
              key={`composer-${groupKey}`}
              botName={groupDefault?.name ?? ''}
              sendKey={prefs.sendKey}
              draft={drafts[groupKey] ?? ''}
              onDraftChange={(text) => setDrafts((all) => ({ ...all, [groupKey]: text }))}
              activeTurnId={groupThread.activeTurnId}
              onSend={(text) => sendToThread(group.id, text)}
              onCancel={cancel}
              mentions={members.map((bot) => ({ id: bot.id, name: bot.name }))}
              readOnly={members.length === 0}
            />
          </>
        ) : selected && thread ? (
          <>
            <header className="conversation-header">
              <div className="pill">
                <Avatar kind={avatarOf(selected)} size="sm" />
                <h1>{selected.name}</h1>
                <code className="chip">{selected.model === 'auto' ? t.editor.auto : selected.model}</code>
              </div>
              <button type="button" className="edit-bot" onClick={() => setEditing({ botId: selected.id })}>
                {t.editBot}
              </button>
            </header>
            <Thread
              key={selected.id}
              bot={selected}
              bots={bots}
              thread={thread}
              table={table}
          showTools={prefs.showTools}
              onDecide={(toolId, decision) => api.decideApproval(thread.threadId, toolId, decision)}
            />
            <Composer
              key={`composer-${selected.id}`}
              botName={selected.name}
              sendKey={prefs.sendKey}
              draft={drafts[selected.id] ?? ''}
              onDraftChange={(text) => setDrafts((all) => ({ ...all, [selected.id]: text }))}
              activeTurnId={thread.activeTurnId}
              onSend={(text) => send(selected.id, text)}
              onCancel={cancel}
            />
          </>
        ) : (
          <div className="empty">
            <div>
              <BlackHole />
              <h1>{t.appName}</h1>
              <p>{loaded ? t.noBots : t.loadingBots}</p>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
