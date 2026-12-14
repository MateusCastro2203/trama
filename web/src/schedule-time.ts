// The window's date fields speak local wall time ("2026-12-14T09:00"); the
// core keeps moments with their offset ("2026-12-14T09:00:00-03:00").

const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const two = (n: number) => String(n).padStart(2, '0');

/** A local time from a date field, as a moment with this computer's offset that day. Null when it is not one. */
export function fromLocalInput(local: string): string | null {
  const match = LOCAL_RE.exec(local);
  if (!match) return null;
  const [, y, m, d, hh, mm] = match.map(Number) as [number, number, number, number, number, number];
  const date = new Date(y, m - 1, d, hh, mm);
  if (Number.isNaN(date.getTime())) return null;
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  return `${y}-${two(m)}-${two(d)}T${two(hh)}:${two(mm)}:00${sign}${two(Math.floor(abs / 60))}:${two(abs % 60)}`;
}

/** A moment, as this computer's local time for a date field. Empty when it is not one. */
export function toLocalInput(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`;
}
