import { expect, test } from 'vitest';
import { makeEvent, type CanonicalEvent } from '../../src/core/events.ts';
import { watchTurnEnds } from '../../src/schedule/turn-ends.ts';

test('each turn ends once, as done, failed, cancelled, or expired when an approval got no answer', () => {
  let publish: (event: CanonicalEvent) => void = () => {};
  const heard: string[] = [];
  const stop = watchTurnEnds((listener) => { publish = listener; return () => { publish = () => {}; }; }, (turnId, how) => heard.push(`${turnId}:${how}`));
  const ctx = (turnId: string) => ({ threadId: 'dm-a', turnId, botId: 'a' });
  publish(makeEvent('user.message', { threadId: 'dm-a', turnId: null, botId: null }, { text: 'x' }));
  publish(makeEvent('turn.completed', ctx('t1'), {}));
  publish(makeEvent('tool.denied', ctx('t2'), { toolId: 'k', reason: 'timeout' }));
  publish(makeEvent('tool.denied', ctx('t3'), { toolId: 'k', reason: 'user' }));
  publish(makeEvent('turn.completed', ctx('t2'), {}));
  publish(makeEvent('turn.completed', ctx('t3'), {}));
  publish(makeEvent('turn.failed', ctx('t4'), { code: 'cancelled', message: 'x' }));
  publish(makeEvent('turn.failed', ctx('t5'), { code: 'driver_error', message: 'x' }));
  expect(heard).toEqual(['t1:done', 't2:expired', 't3:done', 't4:cancelled', 't5:failed']);
  stop();
  publish(makeEvent('turn.completed', ctx('t6'), {}));
  expect(heard).toHaveLength(5);
});
