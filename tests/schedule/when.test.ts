// The time zone is fixed before any date is made: these tests are about local time.
process.env.TZ = 'America/New_York';

import { describe, expect, test } from 'vitest';
import { countBetween, nextAfter, whenSchema, type When } from '../../src/schedule/when.ts';

const local = (y: number, m: number, d: number, hh = 0, mm = 0) => new Date(y, m - 1, d, hh, mm);

describe('once', () => {
  const when: When = { kind: 'once', at: '2026-12-14T09:00:00-05:00' };
  test('a time still ahead is the next run', () => {
    expect(nextAfter(when, local(2026, 12, 13, 12))?.toISOString()).toBe('2026-12-14T14:00:00.000Z');
  });
  test('a time that passed has no next run, and neither has the very minute', () => {
    expect(nextAfter(when, local(2026, 12, 14, 9))).toBeNull();
    expect(nextAfter(when, local(2026, 12, 15))).toBeNull();
  });
});

describe('weekly', () => {
  const weekdays: When = { kind: 'weekly', days: [1, 2, 3, 4, 5], time: '09:00' };
  test('the same day when the hour is still ahead', () => {
    // 2026-12-11 is a Friday.
    expect(nextAfter(weekdays, local(2026, 12, 11, 8, 59))).toEqual(local(2026, 12, 11, 9));
  });
  test('from Friday at nine, the next is Monday at nine', () => {
    expect(nextAfter(weekdays, local(2026, 12, 11, 9))).toEqual(local(2026, 12, 14, 9));
  });
  test('one day a week comes back seven days later', () => {
    expect(nextAfter({ kind: 'weekly', days: [0], time: '23:30' }, local(2026, 12, 13, 23, 30))).toEqual(local(2026, 12, 20, 23, 30));
  });
  test('the night the clock jumps over the hour, that day still has one run', () => {
    // 2027-03-14, New York: 02:00 becomes 03:00.
    const when: When = { kind: 'weekly', days: [0], time: '02:30' };
    const first = nextAfter(when, local(2027, 3, 13, 12));
    expect(first).not.toBeNull();
    expect(first!.getDate()).toBe(14);
    const second = nextAfter(when, first!);
    expect(second!.getDate()).toBe(21);
    expect(countBetween(when, local(2027, 3, 13, 12), local(2027, 3, 15))).toBe(1);
  });
});

describe('every', () => {
  const when: When = { kind: 'every', minutes: 360, from: '2026-12-13T06:00:00-05:00' };
  test('stays aligned to where it started', () => {
    expect(nextAfter(when, local(2026, 12, 13, 13, 10))).toEqual(local(2026, 12, 13, 18));
    expect(nextAfter(when, local(2026, 12, 13, 18))).toEqual(local(2026, 12, 14, 0));
  });
  test('before its start, the start is the next run', () => {
    expect(nextAfter(when, local(2026, 12, 12))).toEqual(local(2026, 12, 13, 6));
  });
  test('counts what falls in a gap, the end included and the beginning not', () => {
    const quarter: When = { kind: 'every', minutes: 15, from: '2026-12-13T00:00:00-05:00' };
    expect(countBetween(quarter, local(2026, 12, 13, 0), local(2026, 12, 13, 8))).toBe(32);
    expect(countBetween(quarter, local(2026, 12, 13, 8), local(2026, 12, 13, 8))).toBe(0);
  });
});

describe('what is refused', () => {
  test.each([
    { kind: 'every', minutes: 14, from: '2026-12-13T06:00:00-05:00' },
    { kind: 'every', minutes: 1441, from: '2026-12-13T06:00:00-05:00' },
    { kind: 'every', minutes: 15.5, from: '2026-12-13T06:00:00-05:00' },
    { kind: 'weekly', days: [], time: '09:00' },
    { kind: 'weekly', days: [1, 1], time: '09:00' },
    { kind: 'weekly', days: [7], time: '09:00' },
    { kind: 'weekly', days: [1], time: '9:00' },
    { kind: 'weekly', days: [1], time: '24:00' },
    { kind: 'once', at: '2026-12-14T09:00:00' },
    { kind: 'once', at: '2026-13-40T09:00:00Z' },
    { kind: 'once', at: 'tomorrow' },
    { kind: 'cron', text: '* * * * *' },
    { kind: 'once', at: '2026-12-14T09:00:00Z', extra: 1 },
  ])('%j', (value) => {
    expect(whenSchema.safeParse(value).success).toBe(false);
  });
  test('the three kinds are accepted', () => {
    for (const value of [
      { kind: 'once', at: '2026-12-14T09:00:00Z' },
      { kind: 'weekly', days: [0, 6], time: '00:00' },
      { kind: 'every', minutes: 1440, from: '2026-12-13T06:00:00-05:00' },
    ]) expect(whenSchema.safeParse(value).success).toBe(true);
  });
});
