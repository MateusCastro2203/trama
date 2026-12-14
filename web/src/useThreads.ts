// Holds one folded ThreadState per conversation and keeps it in sync with the core.
//
// Order matters: the stream is opened first, and history is fetched only after
// the core confirms the subscription. Events that arrive both ways are applied
// once, because foldEvent ignores an id it has already seen.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { CanonicalEvent } from '../../src/core/events.ts';
import { emptyThread, foldEvent, type ThreadState } from '../../src/core/fold.ts';
import type { BotConfig } from '../../src/harness/harness.ts';
import type { Api, ConnectionStatus, ThreadConfig } from './api.ts';

export type Threads = Record<string, ThreadState>;

/** Stage 2 has one direct-message thread per bot. */
export function threadIdFor(botId: string): string {
  return `dm-${botId}`;
}

function applyEvents(threads: Threads, events: CanonicalEvent[]): Threads {
  let next = threads;
  for (const event of events) {
    const before = next[event.threadId] ?? emptyThread(event.threadId);
    const after = foldEvent(before, event);
    if (after !== next[event.threadId]) next = { ...next, [event.threadId]: after };
  }
  return next;
}

export function useThreads(
  api: Api,
  /** Told of each event as it arrives live, with the thread before and after it. History read again is not live. */
  onLive?: (event: CanonicalEvent, before: ThreadState, after: ThreadState) => void,
  /** Told of each named frame other than `threads.changed`, with its data when it has some. */
  onFrame?: (name: string, data?: unknown) => void,
): {
  bots: BotConfig[];
  /** The conversations with several bots. */
  groups: ThreadConfig[];
  threads: Threads;
  status: ConnectionStatus;
  /** False until the bot list arrived once: tells "still loading" from "there are no bots". */
  loaded: boolean;
  /** Fetches the bot list and histories again, e.g. after a bot was created or deleted. */
  reload: () => Promise<void>;
  send: (botId: string, text: string) => Promise<void>;
  /** To a conversation with several bots: the core works out who the message is for. */
  sendToThread: (threadId: string, text: string) => Promise<void>;
  cancel: (turnId: string) => Promise<void>;
} {
  const [bots, setBots] = useState<BotConfig[]>([]);
  const [groups, setGroups] = useState<ThreadConfig[]>([]);
  const [threads, setThreads] = useState<Threads>({});
  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [loaded, setLoaded] = useState(false);
  const alive = useRef(true);
  /** The threads as of the last event, for the live callback. */
  const latest = useRef<Threads>(threads);
  const live = useRef(onLive);
  const frame = useRef(onFrame);
  useEffect(() => {
    latest.current = threads;
    live.current = onLive;
    frame.current = onFrame;
  });

  const reload = useCallback(async () => {
    try {
      const [loadedBots, loadedGroups] = await Promise.all([api.listBots(), api.listThreads()]);
      if (!alive.current) return;
      setBots(loadedBots);
      setGroups(loadedGroups);
      setLoaded(true);
      const ids = [...loadedBots.map((bot) => threadIdFor(bot.id)), ...loadedGroups.map((group) => group.id)];
      const histories = await Promise.all(ids.map((id) => api.history(id)));
      if (!alive.current) return;
      setThreads((current) => applyEvents(current, histories.flat()));
    } catch {
      // The stream reports the connection state; the next reconnect loads again.
    }
  }, [api]);

  useEffect(() => {
    alive.current = true;

    const stop = api.subscribe(
      (event) => {
        const before = latest.current[event.threadId] ?? emptyThread(event.threadId);
        const after = foldEvent(before, event);
        // Kept here too: two events can arrive before the next render.
        if (after !== before) latest.current = { ...latest.current, [event.threadId]: after };
        setThreads((current) => applyEvents(current, [event]));
        live.current?.(event, before, after);
      },
      (next) => {
        setStatus(next);
        // Also runs after every reconnect: whatever happened while the stream
        // was down is recovered from the history.
        if (next === 'connected') void reload();
      },
      // Another window, or the core itself after a bot was deleted, changed the list.
      (notice, data) => {
        if (notice === 'threads.changed') void reload();
        else frame.current?.(notice, data);
      },
    );

    return () => {
      alive.current = false;
      stop();
    };
  }, [api, reload]);

  const send = useCallback(
    async (botId: string, text: string) => {
      await api.send(threadIdFor(botId), botId, text);
    },
    [api],
  );

  const sendToThread = useCallback(
    async (threadId: string, text: string) => {
      await api.send(threadId, null, text);
    },
    [api],
  );

  const cancel = useCallback(
    async (turnId: string) => {
      await api.cancel(turnId);
    },
    [api],
  );

  return { bots, groups, threads, status, loaded, reload, send, sendToThread, cancel };
}
