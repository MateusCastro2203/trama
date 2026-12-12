// What the list shows under a conversation's name: its last line and when.
import type { ThreadState } from '../../src/core/fold.ts';
import type { Lang } from './i18n/index.ts';
import type { Dict } from './i18n/pt.ts';

export type Preview = { text: string; at: string | null };

const MAX_PREVIEW_CHARS = 140;
const LOCALE: Record<Lang, string> = { pt: 'pt-BR', en: 'en-US' };

/**
 * The last line worth showing. A message that is only spaces is skipped for
 * the one before it. `group`: a bot's line says which bot.
 */
export function previewOf(thread: ThreadState, nameOf: (botId: string | null) => string, t: Dict, group = false): Preview | null {
  for (let i = thread.messages.length - 1; i >= 0; i -= 1) {
    const message = thread.messages[i]!;
    // A turn one bot ran for another is working material, not what the conversation said last.
    if (message.parentTurnId !== null) continue;
    const text = message.text.replace(/\s+/g, ' ').trim();
    let line: string | null = null;
    if (text !== '') {
      const cut = text.length > MAX_PREVIEW_CHARS ? `${text.slice(0, MAX_PREVIEW_CHARS).trimEnd()}…` : text;
      line = message.role === 'user' ? `${t.you}: ${cut}` : group ? `${nameOf(message.botId)}: ${cut}` : cut;
    } else if (message.role === 'bot' && message.status === 'streaming') {
      line = t.working;
    } else if (message.role === 'bot' && message.status === 'failed') {
      line = t.failed;
    }
    if (line !== null) return { text: line, at: thread.lastAt };
  }
  return null;
}

/** Today: `09:15`. The day before: "yesterday". Up to six days back: the weekday. Older: day and month. */
export function shortTime(iso: string | null, now: Date, t: Dict, lang: Lang): string {
  if (iso === null) return '';
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return '';
  const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const daysBack = Math.round((startOfDay(now) - startOfDay(when)) / 86_400_000);
  // A time ahead of this clock was written by another machine: shown as a time, not as a guess of the day.
  if (daysBack <= 0) return `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`;
  if (daysBack === 1) return t.yesterday;
  if (daysBack <= 6) return new Intl.DateTimeFormat(LOCALE[lang], { weekday: 'short' }).format(when).replace(/\.$/, '');
  return new Intl.DateTimeFormat(LOCALE[lang], { day: '2-digit', month: '2-digit' }).format(when);
}
