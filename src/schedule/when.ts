// When a schedule runs: once, on some weekdays at an hour, or every N minutes
// from a start. Local time of the computer: "weekdays at nine" means nine on
// the wall clock, whatever the offset that day.

import { z } from 'zod';

export const MIN_EVERY_MINUTES = 15;
export const MAX_EVERY_MINUTES = 1440;

const INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
/** A moment with its offset written out, so the file means the same on any computer. */
const instant = z.string().regex(INSTANT_RE).refine((text) => !Number.isNaN(Date.parse(text)));

export const whenSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('once'), at: instant }),
  z.strictObject({
    kind: z.literal('weekly'),
    /** 0 is Sunday. */
    days: z.array(z.number().int().min(0).max(6)).min(1).max(7).refine((days) => new Set(days).size === days.length),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  }),
  z.strictObject({ kind: z.literal('every'), minutes: z.number().int().min(MIN_EVERY_MINUTES).max(MAX_EVERY_MINUTES), from: instant }),
]);

export type When = z.infer<typeof whenSchema>;

/** The first run strictly after `after`; null when there is none left. */
export function nextAfter(when: When, after: Date): Date | null {
  if (when.kind === 'once') {
    const at = new Date(when.at);
    return at.getTime() > after.getTime() ? at : null;
  }
  if (when.kind === 'every') {
    const from = Date.parse(when.from);
    const step = when.minutes * 60_000;
    if (after.getTime() < from) return new Date(from);
    return new Date(from + (Math.floor((after.getTime() - from) / step) + 1) * step);
  }
  const [hours, minutes] = when.time.split(':').map(Number) as [number, number];
  // Day by day on the calendar, not by adding 24 hours: a day can have 23 or 25.
  for (let ahead = 0; ahead <= 7; ahead += 1) {
    const day = new Date(after.getFullYear(), after.getMonth(), after.getDate() + ahead, hours, minutes);
    // An hour the clock jumps over lands on the hour after it, still on its own day.
    const weekday = new Date(after.getFullYear(), after.getMonth(), after.getDate() + ahead).getDay();
    if (when.days.includes(weekday) && day.getTime() > after.getTime()) return day;
  }
  return null;
}

/** How many runs fall after `after` and up to `until`, `until` included. */
export function countBetween(when: When, after: Date, until: Date): number {
  if (until.getTime() <= after.getTime()) return 0;
  if (when.kind === 'every') {
    const from = Date.parse(when.from);
    const step = when.minutes * 60_000;
    const upTo = (time: number) => (time < from ? 0 : Math.floor((time - from) / step) + 1);
    return upTo(until.getTime()) - upTo(after.getTime());
  }
  let count = 0;
  for (let next = nextAfter(when, after); next !== null && next.getTime() <= until.getTime(); next = nextAfter(when, next)) count += 1;
  return count;
}
