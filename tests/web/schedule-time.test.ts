process.env.TZ = 'America/Sao_Paulo';

import { expect, test } from 'vitest';
import { fromLocalInput, toLocalInput } from '../../web/src/schedule-time.ts';

test('a time typed in the window becomes a moment with its offset, and back', () => {
  expect(fromLocalInput('2026-12-14T09:00')).toBe('2026-12-14T09:00:00-03:00');
  expect(toLocalInput('2026-12-14T12:00:00Z')).toBe('2026-12-14T09:00');
  expect(toLocalInput(fromLocalInput('2026-01-02T23:59')!)).toBe('2026-01-02T23:59');
});

test('what is not a time stays out', () => {
  expect(fromLocalInput('')).toBeNull();
  expect(fromLocalInput('tomorrow')).toBeNull();
  expect(toLocalInput('x')).toBe('');
});
