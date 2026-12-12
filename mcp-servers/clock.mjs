#!/usr/bin/env node
// Date, time and day arithmetic. A model does not know what day it is and
// counts days badly; this server does both. Working days are Monday to
// Friday: it knows no holiday.

import { DAY_MS, dayArg, formatDay, intArg, schema, serve, ToolError } from './lib/serve.mjs';

const MAX_DAYS = 100_000;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const weekdayOf = (ms) => new Date(ms).getUTCDay();
const isWorking = (ms) => weekdayOf(ms) !== 0 && weekdayOf(ms) !== 6;
const date = { type: 'string', description: 'YYYY-MM-DD' };
const working = { type: 'boolean', description: 'Count only Monday to Friday. Holidays are not known.' };

function now(args) {
  const zone = args.timezone === undefined ? new Intl.DateTimeFormat().resolvedOptions().timeZone : args.timezone;
  let parts;
  try {
    if (typeof zone !== 'string') throw new RangeError();
    parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'long', timeZoneName: 'longOffset' }).formatToParts(new Date());
  } catch {
    throw new ToolError('timezone must be an IANA name such as America/Sao_Paulo');
  }
  const get = (type) => parts.find((part) => part.type === type).value;
  const offset = get('timeZoneName').replace('GMT', 'UTC');
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')} ${get('weekday')} (${zone}, ${offset === 'UTC' ? 'UTC+00:00' : offset})`;
}

function addDays(args) {
  let day = dayArg(args, 'date');
  const days = intArg(args, 'days', { min: -MAX_DAYS, max: MAX_DAYS });
  if (args.working === true) {
    const step = Math.sign(days) * DAY_MS;
    for (let left = Math.abs(days); left > 0; ) {
      day += step;
      if (isWorking(day)) left -= 1;
    }
  } else {
    day += days * DAY_MS;
  }
  return `${formatDay(day)} ${WEEKDAYS[weekdayOf(day)]}`;
}

function daysBetween(args) {
  const from = dayArg(args, 'from');
  const to = dayArg(args, 'to');
  const span = Math.round((to - from) / DAY_MS);
  if (args.working !== true) return `${span} ${Math.abs(span) === 1 ? 'day' : 'days'}`;
  if (Math.abs(span) > MAX_DAYS) throw new ToolError('the dates are too far apart to count working days');
  // The same walk add_days does, so the two tools agree: the start day is not counted, the end day is.
  const step = Math.sign(span) * DAY_MS;
  let count = 0;
  for (let day = from; day !== to; ) {
    day += step;
    if (isWorking(day)) count += 1;
  }
  const signed = span < 0 ? -count : count;
  return `${signed === 0 ? 0 : signed} working ${Math.abs(signed) === 1 ? 'day' : 'days'}`;
}

serve({
  name: 'clock',
  tools: [
    { name: 'now', description: 'The current date, time, weekday and time zone of this computer, or of the IANA time zone given.', inputSchema: schema({ timezone: { type: 'string', description: 'For example America/Sao_Paulo' } }), run: async (args) => now(args) },
    { name: 'add_days', description: 'The date a number of days after (or, negative, before) a date, with its weekday.', inputSchema: schema({ date, days: { type: 'integer' }, working }, ['date', 'days']), run: async (args) => addDays(args) },
    { name: 'days_between', description: 'How many days from one date to another; negative when the second is earlier.', inputSchema: schema({ from: date, to: date, working }, ['from', 'to']), run: async (args) => daysBetween(args) },
  ],
});
