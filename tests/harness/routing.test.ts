import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { EventBus } from '../../src/core/bus.ts';
import { makeEvent, type CanonicalEvent, type EventData } from '../../src/core/events.ts';
import { foldThread } from '../../src/core/fold.ts';
import { ThreadStore } from '../../src/core/store.ts';
import { RateLimitError, type Driver, type DriverOutput, type TurnInput } from '../../src/drivers/driver.ts';
import { TurnTokens } from '../../src/gateway/tokens.ts';
import { EngineUnavailableError, fixedBots, Harness, UNSEEN_NOTE } from '../../src/harness/harness.ts';
import { CLASSIFIER_INSTRUCTIONS } from '../../src/router/classify.ts';
import type { ModelTable } from '../../src/router/models.ts';
import { RateLimits, type Available } from '../../src/router/router.ts';

const flat = (score: number) => ({ conversation: score, extraction: score, synthesis: score, code: score, reasoning: score });
const entry = (model: string, costWeight: number, score: number) => ({ model, costWeight, source: 't', scores: flat(score) });
const TWO: ModelTable = { minScore: { low: 50, medium: 70, high: 85 }, models: [entry('fake/fast', 1, 60), entry('fake/careful', 5, 90)] };

const EASY = 'oi';
const HARD = 'Planeje a arquitetura do serviço, passo a passo';
const UNCLEAR = 'Vê se isso faz sentido pra o que a gente combinou ontem';

type Reply = (input: TurnInput) => AsyncGenerator<DriverOutput>;
function abortError(): Error {
  const error = new Error('cancelled');
  error.name = 'AbortError';
  return error;
}
async function* say(text: string, sessionRef?: string): AsyncGenerator<DriverOutput> {
  if (sessionRef) yield { type: 'session.ref', data: { sessionRef } };
  yield { type: 'text.delta', data: { text } };
  yield { type: 'text.done', data: { text } };
  yield { type: 'turn.usage', data: { inputTokens: 7, outputTokens: 3 } };
}
async function* limited(partial = ''): AsyncGenerator<DriverOutput> {
  if (partial) yield { type: 'text.delta', data: { text: partial } };
  throw new RateLimitError('rate limit reached');
}
async function* hang(signal: AbortSignal): AsyncGenerator<DriverOutput> {
  await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
  throw abortError();
}

class Scripted implements Driver {
  readonly inputs: TurnInput[] = [];
  readonly id: string;
  private readonly reply: Reply;
  constructor(id: string, reply: Reply) {
    this.id = id;
    this.reply = reply;
  }
  async probe() {
    return { installed: true, loggedIn: true, models: [] };
  }
  runTurn(input: TurnInput) {
    this.inputs.push(input);
    return this.reply(input);
  }
  /** Turns that were not a classification. */
  get turns() {
    return this.inputs.filter((input) => input.systemPrompt !== CLASSIFIER_INSTRUCTIONS);
  }
  get classifications() {
    return this.inputs.filter((input) => input.systemPrompt === CLASSIFIER_INSTRUCTIONS);
  }
}

let root: string;
let bus: EventBus;
let store: ThreadStore;
let seen: CanonicalEvent[];
let rateLimits: RateLimits;
let tokens: TurnTokens;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cookies-routing-'));
  bus = new EventBus();
  store = new ThreadStore(root);
  seen = [];
  bus.subscribe((e) => seen.push(e));
  rateLimits = new RateLimits();
  tokens = new TurnTokens();
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function build(
  drivers: Record<string, Driver>,
  options: {
    table?: ModelTable | (() => Promise<ModelTable>);
    available?: Available;
    allowedEngines?: string[];
    router?: boolean;
    gateway?: boolean;
    classifyTimeoutMs?: number;
    threads?: boolean;
  } = {},
) {
  const table = options.table ?? TWO;
  const router = {
    table: vi.fn(typeof table === 'function' ? table : async () => table),
    available: vi.fn(async () => options.available ?? { fake: ['fast', 'careful'], other: ['big'] }),
    rateLimits,
  };
  const harness = new Harness({
    bus,
    store,
    drivers,
    tokens,
    gatewayUrl: () => (options.gateway ? 'http://127.0.0.1:1/mcp' : null),
    bots: fixedBots([
      { id: 'auto', name: 'Auto', instructions: 'be brief', model: 'auto', allowedEngines: options.allowedEngines ?? [] },
      { id: 'fixed', name: 'Fixed', instructions: '', model: 'fake/careful' },
      { id: 'boss', name: 'Boss', instructions: '', model: 'fake/careful', internalTools: ['delegate'] },
    ]),
    ...(options.router === false ? {} : { router }),
    classifyTimeoutMs: options.classifyTimeoutMs ?? 40,
    ...(options.threads ? { threads: { get: (id: string) => (id === 'g-room' ? { id, title: 'Room', botIds: ['auto', 'fixed'], defaultBotId: 'auto' } : null) } } : {}),
  });
  return { harness, router };
}

async function ask(harness: Harness, text: string, botId = 'auto', threadId = 'dm-auto') {
  const { turnId } = await harness.sendMessage({ threadId, botId, text });
  await harness.idle();
  return turnId;
}
const types = () => seen.map((e) => e.type);
const routes = () => seen.filter((e) => e.type === 'route.decided').map((e) => e.data as EventData['route.decided']);
const failure = () => seen.find((e) => e.type === 'turn.failed')?.data as EventData['turn.failed'] | undefined;
const answer = async (threadId = 'dm-auto') => foldThread(threadId, await store.read(threadId)).messages.at(-1)!;

describe('a bot with a fixed model', () => {
  test('is not routed: no route event, the table is not read, nothing extra is asked of the engine', async () => {
    const fake = new Scripted('fake', () => say('hello'));
    const { harness, router } = build({ fake });
    await ask(harness, UNCLEAR, 'fixed');
    expect(types()).toEqual(['user.message', 'turn.started', 'text.delta', 'text.done', 'turn.usage', 'turn.completed']);
    expect(seen[1]!.data).toMatchObject({ engine: 'fake', model: 'careful' });
    expect(router.table).not.toHaveBeenCalled();
    expect(fake.inputs).toHaveLength(1);
  });

  test('a rate limit fails the turn and marks the model, so bots in auto avoid it', async () => {
    const fake = new Scripted('fake', () => limited());
    const { harness } = build({ fake });
    await ask(harness, 'hi', 'fixed');
    expect(failure()).toMatchObject({ code: 'driver_error', message: 'rate limit reached' });
    expect([...rateLimits.current()]).toEqual(['fake/careful']);
    expect(fake.inputs).toHaveLength(1);
  });
});

describe('a bot in auto', () => {
  test('the turn starts as auto, then the route says what was chosen and why, then it runs on that model', async () => {
    const fake = new Scripted('fake', () => say('hello'));
    const { harness } = build({ fake });
    const turnId = await ask(harness, EASY);
    expect(types()).toEqual(['user.message', 'turn.started', 'route.decided', 'text.delta', 'text.done', 'turn.usage', 'turn.completed']);
    expect(seen[1]!.data).toEqual({ engine: 'auto', model: 'auto' });
    expect(seen[2]).toMatchObject({ threadId: 'dm-auto', turnId, botId: 'auto' });
    expect(routes()[0]).toEqual({
      taskType: 'conversation',
      difficulty: 'low',
      classifiedBy: 'rules',
      candidates: [
        { model: 'fake/fast', score: 60, costWeight: 1, status: 'eligible' },
        { model: 'fake/careful', score: 90, costWeight: 5, status: 'eligible' },
      ],
      chosen: 'fake/fast',
      reason: 'cheapest_eligible',
    });
    expect(fake.inputs).toHaveLength(1);
    expect(fake.inputs[0]).toMatchObject({ model: 'fast', prompt: EASY, systemPrompt: 'be brief' });
    expect((await answer()).route).toMatchObject({ chosen: 'fake/fast' });
  });

  test('an easy message and a hard one go to different models', async () => {
    const fake = new Scripted('fake', () => say('ok'));
    const { harness } = build({ fake });
    await ask(harness, EASY);
    await ask(harness, HARD);
    expect(routes().map((r) => r.chosen)).toEqual(['fake/fast', 'fake/careful']);
    expect(routes()[1]).toMatchObject({ taskType: 'reasoning', difficulty: 'high', classifiedBy: 'rules' });
    expect(fake.inputs.map((i) => i.model)).toEqual(['fast', 'careful']);
  });

  test('only the engines the bot allows are candidates', async () => {
    const fake = new Scripted('fake', () => say('ok'));
    const other = new Scripted('other', () => say('ok'));
    const table = { ...TWO, models: [...TWO.models, entry('other/big', 9, 95)] };
    const { harness } = build({ fake, other }, { table, allowedEngines: ['other'] });
    await ask(harness, EASY);
    expect(routes()[0]!.chosen).toBe('other/big');
    expect(routes()[0]!.candidates[0]).toMatchObject({ model: 'fake/fast', status: 'not_allowed' });
    expect(fake.inputs).toHaveLength(0);
  });

  test('the table is read again at every turn', async () => {
    let table = TWO;
    const fake = new Scripted('fake', () => say('ok'));
    const { harness } = build({ fake }, { table: async () => table });
    await ask(harness, EASY);
    table = { ...TWO, models: [entry('fake/fast', 9, 60), entry('fake/careful', 1, 90)] };
    await ask(harness, EASY);
    expect(routes().map((r) => r.chosen)).toEqual(['fake/fast', 'fake/careful']);
  });

  test('no model that can be used: the turn fails saying so and the thread is free again', async () => {
    const fake = new Scripted('fake', () => say('ok'));
    const { harness } = build({ fake }, { available: {} });
    await ask(harness, EASY);
    expect(failure()).toEqual({ code: 'driver_error', message: 'no model is available for this bot' });
    expect(routes()).toHaveLength(0);
    expect(fake.inputs).toHaveLength(0);
    await expect(harness.sendMessage({ threadId: 'dm-auto', botId: 'auto', text: EASY })).resolves.toBeDefined();
    await harness.idle();
  });

  test('a table that cannot be read fails the turn instead of hanging it', async () => {
    const fake = new Scripted('fake', () => say('ok'));
    const { harness } = build({ fake }, { table: async () => Promise.reject(new Error('disk on fire')) });
    await ask(harness, EASY);
    expect(failure()).toMatchObject({ code: 'driver_error', message: 'disk on fire' });
  });

  test('without a router the message is refused up front', async () => {
    const { harness } = build({ fake: new Scripted('fake', () => say('ok')) }, { router: false });
    await expect(harness.sendMessage({ threadId: 'dm-auto', botId: 'auto', text: EASY })).rejects.toThrow(EngineUnavailableError);
    expect(seen).toHaveLength(0);
  });
});

describe('when the rules do not decide', () => {
  const classifying = (reply: Reply, classifier: Reply) =>
    new Scripted('fake', (input) => (input.systemPrompt === CLASSIFIER_INSTRUCTIONS ? classifier(input) : reply(input)));

  test('the cheapest model is asked once, with no tools and no session, and what that cost is in the route', async () => {
    const fake = classifying(
      () => say('done'),
      () => say('{"taskType":"code","difficulty":"high"}'),
    );
    const { harness } = build({ fake });
    await ask(harness, UNCLEAR);
    expect(fake.classifications).toHaveLength(1);
    expect(fake.classifications[0]).toMatchObject({ model: 'fast', mcpEndpoint: null, sessionRef: null });
    expect(fake.classifications[0]!.prompt).toContain(UNCLEAR);
    expect(routes()[0]).toMatchObject({
      taskType: 'code',
      difficulty: 'high',
      classifiedBy: 'model',
      classifier: { model: 'fake/fast', inputTokens: 7, outputTokens: 3 },
      chosen: 'fake/careful',
    });
    expect(fake.turns.map((t) => t.model)).toEqual(['careful']);
    expect(fake.turns[0]!.prompt).toBe(UNCLEAR);
  });

  test('what the classifier wrote never shows in the conversation', async () => {
    const fake = classifying(
      () => say('done'),
      () => say('{"taskType":"code","difficulty":"high"}', 'classifier-session'),
    );
    const { harness } = build({ fake });
    await ask(harness, UNCLEAR);
    expect(seen.some((e) => e.type !== 'route.decided' && JSON.stringify(e.data).includes('taskType'))).toBe(false);
    expect((await answer()).text).toBe('done');
    expect(seen.filter((e) => e.type === 'session.ref')).toHaveLength(0);
    expect(types().filter((t) => t === 'turn.usage')).toHaveLength(1);
  });

  test('a long message is cut before it goes to the classifier', async () => {
    const fake = classifying(
      () => say('done'),
      () => say('{"taskType":"synthesis","difficulty":"low"}'),
    );
    const { harness } = build({ fake });
    await ask(harness, `${UNCLEAR} ${'x'.repeat(50_000)}`);
    expect(fake.classifications[0]!.prompt.length).toBeLessThan(5_000);
    expect(fake.turns[0]!.prompt.length).toBeGreaterThan(50_000);
  });

  test.each<[string, Reply]>([
    ['answers something else', () => say('I think this is hard. Use the big model.')],
    ['answers with a value outside the list', () => say('{"taskType":"code","difficulty":"extreme"}')],
    ['fails', async function* () { throw new Error('boom'); }],
    ['hits a rate limit', () => limited()],
    ['does not answer in time', (input) => hang(input.signal)],
  ])('a classifier that %s does not fail the turn: the default applies', async (_name, classifier) => {
    const fake = classifying(() => say('done'), classifier);
    const { harness } = build({ fake }, { table: { ...TWO, models: [entry('fake/fast', 1, 75), entry('fake/careful', 5, 90)] } });
    await ask(harness, UNCLEAR);
    expect(routes()[0]).toMatchObject({ taskType: 'conversation', difficulty: 'medium', classifiedBy: 'default' });
    expect(routes()[0]).not.toHaveProperty('classifier');
    expect(types().at(-1)).toBe('turn.completed');
  });

  test('a classifier that hit a rate limit is marked, and the turn runs on another model', async () => {
    const fake = classifying(() => say('done'), () => limited());
    const { harness } = build({ fake });
    await ask(harness, UNCLEAR);
    expect(routes()[0]).toMatchObject({ chosen: 'fake/careful' });
    expect(routes()[0]!.candidates[0]).toMatchObject({ model: 'fake/fast', status: 'rate_limited' });
  });

  test('cancelling while the task is being classified ends the turn as cancelled', async () => {
    const fake = classifying(() => say('done'), (input) => hang(input.signal));
    const { harness } = build({ fake }, { classifyTimeoutMs: 30_000 });
    const { turnId } = await harness.sendMessage({ threadId: 'dm-auto', botId: 'auto', text: UNCLEAR });
    await vi.waitFor(() => expect(fake.classifications).toHaveLength(1));
    harness.cancelTurn(turnId);
    await harness.idle();
    expect(failure()).toMatchObject({ code: 'cancelled' });
    expect(routes()).toHaveLength(0);
    expect(fake.turns).toHaveLength(0);
  });
});

describe('a rate limit on the chosen model', () => {
  const limitedOn = (model: string, partial = '') =>
    new Scripted('fake', (input) => (input.model === model ? limited(partial) : say(`from ${input.model}`)));

  test('before any tool: the turn is redone on the next model, and what the first one wrote is dropped', async () => {
    const fake = limitedOn('fast', 'half an ans');
    const { harness } = build({ fake });
    await ask(harness, EASY);
    expect(types()).toEqual([
      'user.message', 'turn.started', 'route.decided', 'text.delta',
      'route.decided', 'text.delta', 'text.done', 'turn.usage', 'turn.completed',
    ]);
    expect(routes().map((r) => [r.chosen, r.reason])).toEqual([
      ['fake/fast', 'cheapest_eligible'],
      ['fake/careful', 'retry_after_rate_limit'],
    ]);
    expect(routes()[1]!.candidates[0]).toMatchObject({ model: 'fake/fast', status: 'rate_limited' });
    const message = await answer();
    expect(message).toMatchObject({ text: 'from careful', status: 'done', route: { chosen: 'fake/careful' } });
    expect([...rateLimits.current()]).toEqual(['fake/fast']);
  });

  test('the next message does not try the limited model again', async () => {
    const fake = limitedOn('fast');
    const { harness } = build({ fake });
    await ask(harness, EASY);
    seen.length = 0;
    await ask(harness, EASY);
    expect(routes().map((r) => [r.chosen, r.reason])).toEqual([['fake/careful', 'cheapest_eligible']]);
  });

  test('after a tool was requested: the turn fails and nothing is redone', async () => {
    const holder: { harness?: Harness } = {};
    const fake = new Scripted('fake', async function* (input) {
      if (input.model === 'fast') {
        const turn = seen.find((e) => e.type === 'turn.started')!;
        const ctx = { threadId: turn.threadId, turnId: turn.turnId!, botId: turn.botId! };
        await holder.harness!.emit(makeEvent('tool.requested', ctx, { toolId: 'x1', name: 'notes__read_note', input: '{}' }));
        await holder.harness!.emit(makeEvent('tool.result', ctx, { toolId: 'x1', ok: true, preview: 'done' }));
        throw new RateLimitError('rate limit reached');
      }
      yield* say('from careful');
    });
    const { harness } = build({ fake });
    holder.harness = harness;
    await ask(harness, EASY);
    expect(routes()).toHaveLength(1);
    expect(failure()).toMatchObject({ code: 'driver_error', message: 'rate limit reached' });
    expect(fake.inputs.map((i) => i.model)).toEqual(['fast']);
    expect([...rateLimits.current()]).toEqual(['fake/fast']);
  });

  test('no other model left: the turn fails saying so', async () => {
    const fake = new Scripted('fake', () => limited());
    const { harness } = build({ fake });
    await ask(harness, EASY);
    expect(routes().map((r) => r.chosen)).toEqual(['fake/fast', 'fake/careful']);
    expect(failure()).toEqual({
      code: 'driver_error',
      message: 'the model hit its rate limit and no other model is available: rate limit reached',
    });
    expect(fake.inputs).toHaveLength(2);
  });

  test('a cancel is never mistaken for a rate limit', async () => {
    const fake = new Scripted('fake', (input) => hang(input.signal));
    const { harness } = build({ fake });
    const { turnId } = await harness.sendMessage({ threadId: 'dm-auto', botId: 'auto', text: EASY });
    await vi.waitFor(() => expect(fake.inputs).toHaveLength(1));
    harness.cancelTurn(turnId);
    await harness.idle();
    expect(failure()).toMatchObject({ code: 'cancelled' });
    expect(routes()).toHaveLength(1);
  });
});

describe('a delegated task for a bot in auto', () => {
  test('is routed by the text of the task', async () => {
    const holder: { harness?: Harness } = {};
    const fake = new Scripted('fake', async function* (input) {
      if (input.prompt === 'go') {
        const grant = tokens.resolve(input.mcpEndpoint!.token)!;
        const result = await holder.harness!.runChildTurn(grant, { botId: 'auto', task: HARD });
        yield* say(`child said: ${result}`);
      } else yield* say(`from ${input.model}`);
    });
    const { harness } = build({ fake }, { gateway: true });
    holder.harness = harness;
    await ask(harness, 'go', 'boss', 'dm-boss');
    const child = seen.find((e) => e.type === 'turn.started' && e.botId === 'auto')!;
    expect(child.data).toMatchObject({ engine: 'auto', model: 'auto', task: HARD });
    expect(routes()).toHaveLength(1);
    expect(seen.find((e) => e.type === 'route.decided')).toMatchObject({ turnId: child.turnId, botId: 'auto' });
    expect(routes()[0]).toMatchObject({ taskType: 'reasoning', difficulty: 'high', chosen: 'fake/careful' });
    const boss = foldThread('dm-boss', await store.read('dm-boss')).messages.find((m) => m.botId === 'boss')!;
    expect(boss.text).toContain('child said: from careful');
  });
});

describe('the conversation when the router changes model', () => {
  const table: ModelTable = { ...TWO, models: [entry('fake/fast', 1, 60), entry('other/big', 9, 95)] };
  const pair = () => ({
    fake: new Scripted('fake', () => say('small answer', 'fake-session')),
    other: new Scripted('other', () => say('big answer', 'other-session')),
  });

  test('same engine: the session continues and the prompt is the message alone', async () => {
    const fake = new Scripted('fake', (input) => say(`from ${input.model}`, 'fake-session'));
    const { harness } = build({ fake });
    await ask(harness, EASY);
    await ask(harness, HARD);
    expect(fake.inputs.map((i) => [i.model, i.sessionRef, i.prompt])).toEqual([
      ['fast', null, EASY],
      ['careful', 'fake-session', HARD],
    ]);
  });

  test('another engine: a new session, and the message comes after a summary of what was said so far', async () => {
    const drivers = pair();
    const { harness } = build(drivers, { table });
    await ask(harness, EASY);
    await ask(harness, HARD);
    const input = drivers.other.inputs[0]!;
    expect(input.sessionRef).toBeNull();
    expect(input.prompt).toMatch(/^Earlier in this conversation/);
    expect(input.prompt).toContain(`User: ${EASY}`);
    expect(input.prompt).toContain('You: small answer');
    expect(input.prompt.endsWith(HARD)).toBe(true);
    expect(input.prompt.match(new RegExp(HARD, 'g'))).toHaveLength(1);
  });

  test('the summary holds only what was said to this bot, not to another bot of the same thread', async () => {
    const drivers = pair();
    const { harness } = build(drivers, { table });
    await ask(harness, EASY);
    await ask(harness, 'something for the other bot', 'fixed', 'dm-auto');
    await ask(harness, HARD);
    const input = drivers.other.inputs[0]!;
    expect(input.prompt).toContain(`User: ${EASY}`);
    expect(input.prompt).not.toContain('something for the other bot');
  });

  test('back to the first engine: its old session is not resumed, because it missed part of the conversation', async () => {
    const drivers = pair();
    const { harness } = build(drivers, { table });
    await ask(harness, EASY);
    await ask(harness, HARD);
    await ask(harness, EASY);
    const back = drivers.fake.inputs[1]!;
    expect(back.sessionRef).toBeNull();
    expect(back.prompt).toContain('You: big answer');
    await ask(harness, EASY);
    expect(drivers.fake.inputs[2]).toMatchObject({ sessionRef: 'fake-session', prompt: EASY });
  });

  test('the engine of the last turn is known after a restart', async () => {
    const drivers = pair();
    await ask(build(drivers, { table }).harness, EASY);
    const again = pair();
    await ask(build(again, { table }).harness, HARD);
    expect(again.other.inputs[0]!.prompt).toContain(`User: ${EASY}`);
  });

  test('the summary is bounded', async () => {
    const drivers = {
      fake: new Scripted('fake', () => say('y'.repeat(30_000))),
      other: new Scripted('other', () => say('big answer')),
    };
    const { harness } = build(drivers, { table });
    for (let i = 0; i < 25; i += 1) await ask(harness, EASY);
    await ask(harness, HARD);
    expect(drivers.other.inputs[0]!.prompt.length).toBeLessThan(9_000);
  });
});

describe('a bot in auto inside a thread with several bots', () => {
  test('the line about unseen messages is not part of what is classified: a greeting is still a greeting', async () => {
    const fake = new Scripted('fake', () => say('hello'));
    const { harness } = build({ fake }, { threads: true });
    await harness.sendMessage({ threadId: 'g-room', text: '@fixed something for the other bot' });
    await harness.idle();
    await harness.sendMessage({ threadId: 'g-room', text: EASY });
    await harness.idle();
    expect(routes()).toHaveLength(1);
    expect(routes()[0]).toMatchObject({ taskType: 'conversation', difficulty: 'low', classifiedBy: 'rules', chosen: 'fake/fast' });
    expect(fake.classifications).toEqual([]);
    // The bot itself still gets the line.
    expect(fake.turns.at(-1)!.prompt).toBe(`${UNSEEN_NOTE}\n\n${EASY}`);
  });
});
