// What the person chose for this window: the key that sends, whether to be
// told when a bot finishes. Kept in the window's own storage, like the
// language: none of it changes what the core does.

import { useSyncExternalStore } from 'react';

export type SendKey = 'enter' | 'mod-enter';
export type Prefs = { sendKey: SendKey; notify: boolean };

export const DEFAULT_PREFS: Prefs = Object.freeze({ sendKey: 'enter', notify: true });
const STORAGE_KEY = 'trama.prefs';

/** Each field on its own: one bad value does not throw the others away. */
export function readPrefs(): Prefs {
  let saved: unknown = null;
  try {
    saved = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? 'null');
  } catch {
    // Unreadable or no storage: the defaults.
  }
  const from = typeof saved === 'object' && saved !== null && !Array.isArray(saved) ? (saved as Record<string, unknown>) : {};
  return {
    sendKey: from.sendKey === 'enter' || from.sendKey === 'mod-enter' ? from.sendKey : DEFAULT_PREFS.sendKey,
    notify: typeof from.notify === 'boolean' ? from.notify : DEFAULT_PREFS.notify,
  };
}

export function writePrefs(prefs: Prefs): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // The choice still holds for this session.
  }
}

type KeyPress = { key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; isComposing: boolean };

/** Whether this key press sends the message. An Enter that confirms an IME candidate never does. */
export function sendsOn(sendKey: SendKey, press: KeyPress): boolean {
  if (press.key !== 'Enter' || press.isComposing) return false;
  return sendKey === 'enter' ? !press.shiftKey : press.metaKey || press.ctrlKey;
}

let current: Prefs = readPrefs();
const listeners = new Set<() => void>();

function setPrefs(change: Partial<Prefs>): void {
  current = { ...current, ...change };
  writePrefs(current);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePrefs(): { prefs: Prefs; setPrefs: (change: Partial<Prefs>) => void } {
  const prefs = useSyncExternalStore(subscribe, () => current, () => current);
  return { prefs, setPrefs };
}
