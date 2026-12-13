import { describe, expect, test } from 'vitest';
import { makeEvent, parseEvent, TOOL_INPUT_MAX_CHARS, type CanonicalEvent } from '../../src/core/events.ts';
import { emptyThread, foldEvent, foldThread } from '../../src/core/fold.ts';

const ctx = { threadId: 'dm-a', turnId: 't1', botId: 'a' };
const started = makeEvent('turn.started', ctx, { engine: 'claude', model: 'haiku' });
const requested = (toolId: string, input = '{"name":"segunda.md"}') =>
  makeEvent('tool.requested', ctx, { toolId, name: 'notes · read_note', input });
const needed = (toolId: string) => makeEvent('tool.approval_needed', ctx, { toolId });
const approved = (toolId: string) => makeEvent('tool.approved', ctx, { toolId });
const denied = (toolId: string, reason: 'user' | 'timeout' | 'cancelled' = 'user') =>
  makeEvent('tool.denied', ctx, { toolId, reason });
const result = (toolId: string, ok: boolean) => makeEvent('tool.result', ctx, { toolId, ok, preview: 'text' });
const completed = makeEvent('turn.completed', ctx, {});

describe('approval events', () => {
  test('survive a JSON round trip', () => {
    for (const event of [needed('u1'), approved('u1'), denied('u1'), denied('u1', 'timeout'), denied('u1', 'cancelled')]) {
      expect(parseEvent(JSON.parse(JSON.stringify(event)))).toEqual(event);
    }
  });

  test.each([
    ['an unknown reason', { ...denied('u1'), data: { toolId: 'u1', reason: 'bored' } }],
    ['a denial without a reason', { ...denied('u1'), data: { toolId: 'u1' } }],
    ['an empty toolId', { ...needed('u1'), data: { toolId: '' } }],
    ['an extra field', { ...approved('u1'), data: { toolId: 'u1', by: 'the model' } }],
    ['five scripts', { ...needed('u1'), data: { toolId: 'u1', scripts: Array.from({ length: 5 }, (_, i) => ({ path: `${i}.py`, sha256: 'a'.repeat(64), text: '' })) } }],
    ['a script longer than the limit', { ...needed('u1'), data: { toolId: 'u1', scripts: [{ path: 'x.py', sha256: 'a'.repeat(64), text: 'x'.repeat(8_001) }] } }],
    ['a script with a hash that is not one', { ...needed('u1'), data: { toolId: 'u1', scripts: [{ path: 'x.py', sha256: 'nope', text: '' }] } }],
    ['a script on an approval, which has none', { ...approved('u1'), data: { toolId: 'u1', scripts: [] } }],
  ])('rejects %s', (_name, event) => {
    expect(() => parseEvent(event)).toThrow();
  });
});

describe('scripts on an approval request', () => {
  const scripts = [{ path: 'x.py', sha256: 'ab'.repeat(32), text: 'print(1)\n' }];
  const withScripts = makeEvent('tool.approval_needed', ctx, { toolId: 'u1', scripts });

  test('the event survives a round trip, with and without them (old histories have none)', () => {
    expect(parseEvent(JSON.parse(JSON.stringify(withScripts)))).toEqual(withScripts);
    const plain = needed('u1');
    expect(parseEvent(JSON.parse(JSON.stringify(plain)))).toEqual(plain);
  });

  test('the waiting tool keeps them, and still has them after it ran: what was approved stays on record', () => {
    const waitingTool = foldThread('dm-a', [started, requested('u1'), withScripts]).messages.at(-1)!.tools[0]!;
    expect(waitingTool).toMatchObject({ status: 'waiting', scripts });
    const done = foldThread('dm-a', [started, requested('u1'), withScripts, approved('u1'), result('u1', true)]).messages.at(-1)!.tools[0]!;
    expect(done).toMatchObject({ status: 'ok', scripts });
  });

  test('a file can be marked as what the call destroys; any other mark is refused', () => {
    const lost = makeEvent('tool.approval_needed', ctx, { toolId: 'u1', scripts: [{ ...scripts[0]!, use: 'lost' }] });
    expect(parseEvent(JSON.parse(JSON.stringify(lost)))).toEqual(lost);
    expect(foldThread('dm-a', [started, requested('u1'), lost]).messages.at(-1)!.tools[0]!.scripts).toEqual([{ ...scripts[0]!, use: 'lost' }]);
    expect(() => parseEvent({ ...lost, data: { toolId: 'u1', scripts: [{ ...scripts[0]!, use: 'kept' }] } })).toThrow();
  });

  test('a request without scripts adds no field to the tool', () => {
    expect('scripts' in foldThread('dm-a', [started, requested('u1'), needed('u1')]).messages.at(-1)!.tools[0]!).toBe(false);
  });
});

describe('folding approval events', () => {
  const statuses = (events: CanonicalEvent[]) => foldThread('dm-a', events).messages.at(-1)!.tools.map((t) => t.status);

  test('a tool keeps what it was asked to do', () => {
    const [tool] = foldThread('dm-a', [started, requested('u1')]).messages.at(-1)!.tools;
    expect(tool).toEqual({ id: 'u1', name: 'notes · read_note', status: 'running', input: '{"name":"segunda.md"}', inputTruncated: false });
  });

  test('an input that fills the limit is marked as possibly cut', () => {
    const cut = (length: number) =>
      foldThread('dm-a', [started, requested('u1', 'x'.repeat(length))]).messages.at(-1)!.tools[0]!.inputTruncated;
    expect(cut(TOOL_INPUT_MAX_CHARS - 1)).toBe(false);
    expect(cut(TOOL_INPUT_MAX_CHARS)).toBe(true);
  });

  test('approval needed makes the call wait', () => {
    expect(statuses([started, requested('u1'), needed('u1')])).toEqual(['waiting']);
  });

  test('approved puts it back to running, and the result closes it', () => {
    expect(statuses([started, requested('u1'), needed('u1'), approved('u1')])).toEqual(['running']);
    expect(statuses([started, requested('u1'), needed('u1'), approved('u1'), result('u1', true)])).toEqual(['ok']);
  });

  test('denied stays denied, also after the result that closes the call', () => {
    expect(statuses([started, requested('u1'), needed('u1'), denied('u1')])).toEqual(['denied']);
    expect(statuses([started, requested('u1'), needed('u1'), denied('u1'), result('u1', false)])).toEqual(['denied']);
  });

  test('two calls of one turn are decided independently', () => {
    expect(statuses([started, requested('u1'), requested('u2'), needed('u1'), needed('u2'), denied('u2'), approved('u1')])).toEqual([
      'running',
      'denied',
    ]);
  });

  test.each([
    ['turn.completed', completed],
    ['turn.failed', makeEvent('turn.failed', ctx, { code: 'driver_error', message: 'x' })],
    ['a cancelled turn', makeEvent('turn.failed', ctx, { code: 'cancelled', message: 'x' })],
  ])('%s closes a waiting call as denied', (_name, end) => {
    expect(statuses([started, requested('u1'), needed('u1'), end])).toEqual(['denied']);
  });

  test('a root turn that ends closes the waiting call of a child', () => {
    const child = { threadId: 'dm-a', turnId: 'c1', botId: 'b' };
    const state = foldThread('dm-a', [
      started,
      makeEvent('turn.started', child, { engine: 'claude', model: 'haiku', parentTurnId: 't1', task: 'x' }),
      makeEvent('tool.requested', child, { toolId: 'u1', name: 'n', input: '{}' }),
      makeEvent('tool.approval_needed', child, { toolId: 'u1' }),
      makeEvent('turn.failed', ctx, { code: 'cancelled', message: 'x' }),
    ]);
    expect(state.messages.at(-1)!.tools[0]!.status).toBe('denied');
  });

  test('a decision only applies to a call that is waiting', () => {
    const running = foldThread('dm-a', [started, requested('u1')]);
    expect(foldEvent(running, approved('u1'))).toBe(running);
    expect(foldEvent(running, denied('u1'))).toBe(running);
    const done = foldThread('dm-a', [started, requested('u1'), result('u1', true)]);
    expect(foldEvent(done, needed('u1'))).toBe(done);
  });

  test('approval events for an unknown call or a finished turn return the same state', () => {
    const empty = emptyThread('dm-a');
    const open = foldThread('dm-a', [started]);
    const finished = foldThread('dm-a', [started, requested('u1'), needed('u1'), completed]);
    for (const event of [needed('u1'), approved('u1'), denied('u1')]) {
      expect(foldEvent(empty, event)).toBe(empty);
      expect(foldEvent(open, needed('nope'))).toBe(open);
      expect(foldEvent(finished, event)).toBe(finished);
    }
  });

  test('folding never changes the state it was given', () => {
    const before = foldThread('dm-a', [started, requested('u1'), needed('u1')]);
    const snapshot = JSON.stringify(before.messages);
    foldEvent(before, approved('u1'));
    foldEvent(before, denied('u1'));
    foldEvent(before, completed);
    expect(JSON.stringify(before.messages)).toBe(snapshot);
  });
});
