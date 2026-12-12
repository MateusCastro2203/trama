import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { EventBus } from '../../src/core/bus.ts';
import { POST_MAX_CHARS, type CanonicalEvent } from '../../src/core/events.ts';
import { foldThread } from '../../src/core/fold.ts';
import { ThreadStore } from '../../src/core/store.ts';
import type { Driver, DriverOutput, TurnInput } from '../../src/drivers/driver.ts';
import { Approvals } from '../../src/gateway/approvals.ts';
import { Gateway } from '../../src/gateway/gateway.ts';
import { internalTools } from '../../src/gateway/internal-tools.ts';
import { TurnTokens, type TurnGrant } from '../../src/gateway/tokens.ts';
import {
  BotNotInThreadError,
  EmptyMessageError,
  Harness,
  MAX_POSTS_PER_TURN,
  ThreadHasNoBotsError,
  TurnActiveError,
  UNSEEN_NOTE,
  UnknownAddresseeError,
} from '../../src/harness/harness.ts';
import type { BotConfig } from '../../src/registry/registry.ts';
import { UnknownThreadError, type ThreadConfig } from '../../src/registry/threads.ts';

let root: string;
let store: ThreadStore;
let tokens: TurnTokens;
let harness: Harness;
let gateway: Gateway;
let approvals: Approvals;
let seen: CanonicalEvent[];
let inputs: (TurnInput & { botId: string })[];
let lastGrant: TurnGrant | null;
let bots: BotConfig[];
let threads: Record<string, ThreadConfig>;

const bot = (id: string, change: Partial<BotConfig> = {}): BotConfig => ({
  id, name: id.toUpperCase(), instructions: `I am ${id}`, model: 'eng/m', mcpServers: [], internalTools: [], sensitiveTools: [], allowedEngines: [], ...change,
});
const untilAbort = (signal: AbortSignal) =>
  new Promise<never>((_resolve, reject) => {
    const stop = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
  });

/**
 * A driver whose "model" follows the prompt, reaching its tools through the gateway as an engine does:
 *   say <text> · tools · read · post <a>|<b> · postmany <n> · delegate <bot> <task> · wait
 * A hint in front of the prompt (the note about unseen messages) is skipped.
 */
const driver: Driver = {
  id: 'eng',
  async probe() {
    return { installed: true, loggedIn: true, models: ['m'] };
  },
  async *runTurn(input: TurnInput): AsyncIterable<DriverOutput> {
    const grant = tokens.resolve(input.mcpEndpoint!.token)!;
    inputs.push({ ...input, botId: grant.botId });
    lastGrant = grant;
    const listed = (await gateway.listTools(grant)).map((tool) => tool.name);
    const call = async (name: string, args: unknown) => {
      const outcome = await gateway.callTool(grant, name, args, input.signal);
      return `${outcome.isError ? 'error: ' : ''}${outcome.text}`;
    };
    yield { type: 'session.ref', data: { sessionRef: `session-${inputs.length}` } };
    const [verb, ...rest] = input.prompt.replace(`${UNSEEN_NOTE}\n\n`, '').split(' ');
    const arg = rest.join(' ');
    let text = '';
    if (verb === 'say') text = arg;
    else if (verb === 'tools') text = listed.join(',');
    else if (verb === 'read') text = await call('read_thread', {});
    else if (verb === 'post') {
      const results: string[] = [];
      for (const note of arg.split('|')) results.push(await call('post_to_thread', { text: note }));
      text = results.join(',');
    }
    else if (verb === 'postmany') {
      const results: string[] = [];
      for (let i = 0; i < Number(arg); i += 1) results.push(await call('post_to_thread', { text: `note ${i}` }));
      text = results.at(-1)!;
    } else if (verb === 'delegate') text = await call('delegate', { bot: rest[0], task: rest.slice(1).join(' ') });
    else if (verb === 'wait') await untilAbort(input.signal);
    yield { type: 'text.delta', data: { text } };
    yield { type: 'text.done', data: { text } };
  },
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cookies-group-'));
  const bus = new EventBus();
  store = new ThreadStore(root);
  tokens = new TurnTokens();
  approvals = new Approvals();
  seen = [];
  inputs = [];
  lastGrant = null;
  bus.subscribe((e) => seen.push(e));
  bots = [
    bot('a'),
    bot('b'),
    bot('c'),
    bot('boss', { internalTools: ['delegate'] }),
    bot('poster', { internalTools: ['post_to_thread'] }),
    bot('careful', { internalTools: ['post_to_thread'], sensitiveTools: ['post_to_thread'] }),
    bot('reader', { internalTools: ['read_thread'] }),
  ];
  threads = {
    'g-room': { id: 'g-room', title: 'Room', botIds: ['a', 'b', 'boss', 'poster', 'careful'], defaultBotId: 'a' },
    'g-empty': { id: 'g-empty', title: 'Empty', botIds: [], defaultBotId: null },
  };
  const source = { list: () => bots, get: (id: string) => bots.find((b) => b.id === id) ?? null };
  const registry = { get: (id: string) => threads[id] ?? null };
  harness = new Harness({ bus, store, drivers: { eng: driver }, bots: source, tokens, gatewayUrl: () => 'http://127.0.0.1:1/mcp', threads: registry });
  gateway = new Gateway({
    bots: source,
    connectors: { listTools: async () => [], callTool: async () => ({ text: '', isError: true }), recycle: async () => {} },
    internal: internalTools({ harness, bots: source, threads: registry }),
    catalog: [],
    emit: (event) => harness.emit(event),
    approvals,
    threads: registry,
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
  harness.cancelAll();
  await harness.idle();
  await rm(root, { recursive: true, force: true });
});

async function send(text: string, change: { threadId?: string; botId?: string } = {}) {
  const sent = await harness.sendMessage({ threadId: 'g-room', text, ...change });
  await harness.idle();
  return sent;
}
const textOf = (turnId: string) => seen.flatMap((e) => (e.type === 'text.done' && e.turnId === turnId ? [e.data.text] : [])).at(-1);
const of = <T extends CanonicalEvent['type']>(type: T) => seen.filter((e): e is Extract<CanonicalEvent, { type: T }> => e.type === type);
const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(check()).toBe(true);
};

describe('who a message goes to', () => {
  test('no mention: the default bot; the event says who got it', async () => {
    const sent = await send('say hi');
    expect(sent.botId).toBe('a');
    expect(of('user.message').map((e) => e.data)).toEqual([{ text: 'say hi', to: 'a' }]);
    expect(of('turn.started').map((e) => e.botId)).toEqual(['a']);
  });

  test('a mention at the start: that bot gets the text without the mention, and the event keeps what was typed', async () => {
    const sent = await send('@B say yo');
    expect(sent.botId).toBe('b');
    expect(of('user.message').map((e) => e.data)).toEqual([{ text: '@B say yo', to: 'b' }]);
    expect(inputs.map((i) => [i.botId, i.prompt, i.systemPrompt])).toEqual([['b', 'say yo', 'I am b']]);
    expect(textOf(sent.turnId)).toBe('yo');
  });

  test('a client may name the bot itself, if it is a member', async () => {
    expect((await send('say x', { botId: 'b' })).botId).toBe('b');
    await expect(send('say x', { botId: 'c' })).rejects.toBeInstanceOf(BotNotInThreadError);
  });

  test.each([
    ['@c say x', UnknownAddresseeError],
    ['@nobody say x', UnknownAddresseeError],
    ['@b', EmptyMessageError],
    ['   ', EmptyMessageError],
  ])('"%s" is refused: no event, no turn, and the thread is free for the next message', async (text, kind) => {
    await expect(send(text)).rejects.toBeInstanceOf(kind);
    expect(seen).toEqual([]);
    expect(await store.read('g-room')).toEqual([]);
    expect((await send('say ok')).botId).toBe('a');
  });

  test('a thread whose bots were all deleted takes no message; a group id nobody registered is unknown', async () => {
    await expect(send('say x', { threadId: 'g-empty' })).rejects.toBeInstanceOf(ThreadHasNoBotsError);
    await expect(send('say x', { threadId: 'g-gone', botId: 'a' })).rejects.toBeInstanceOf(UnknownThreadError);
    expect(seen).toEqual([]);
  });

  test('a conversation with one bot works as before: the bot is named by the client, and a mention is only text', async () => {
    const sent = await send('say @b hello', { threadId: 'dm-a', botId: 'a' });
    expect(textOf(sent.turnId)).toBe('@b hello');
    expect(of('user.message')[0]!.data).toEqual({ text: 'say @b hello', to: 'a' });
    await expect(send('say x', { threadId: 'dm-a' })).rejects.toBeInstanceOf(UnknownAddresseeError);
  });

  test('a member that was deleted is not reachable, even by the client naming it', async () => {
    bots = bots.filter((b) => b.id !== 'b');
    await expect(send('@b say x')).rejects.toBeInstanceOf(UnknownAddresseeError);
    await expect(send('say x', { botId: 'b' })).rejects.toThrow();
  });

  test('two messages at once, to different bots: the second is refused and leaves nothing behind', async () => {
    const first = harness.sendMessage({ threadId: 'g-room', text: 'wait' });
    await expect(harness.sendMessage({ threadId: 'g-room', text: '@b say x' })).rejects.toBeInstanceOf(TurnActiveError);
    await first;
    expect(of('user.message')).toHaveLength(1);
    harness.cancelAll();
  });

  test('a bot taken out of the thread while its turn runs finishes it; the next message no longer reaches it', async () => {
    const { turnId } = await harness.sendMessage({ threadId: 'g-room', text: '@b wait' });
    await until(() => inputs.length === 1);
    threads['g-room'] = { ...threads['g-room']!, botIds: ['a'] };
    harness.cancelTurn(turnId);
    await harness.idle();
    expect(of('turn.failed').map((e) => e.data.code)).toEqual(['cancelled']);
    await expect(send('@b say x')).rejects.toBeInstanceOf(UnknownAddresseeError);
  });
});

describe('what each bot sees', () => {
  test('each bot of a thread has its own engine session', async () => {
    await send('say one');
    await send('@b say two');
    await send('say three');
    await send('@b say four');
    expect(inputs.map((i) => [i.botId, i.sessionRef])).toEqual([
      ['a', null],
      ['b', null],
      ['a', 'session-1'],
      ['b', 'session-2'],
    ]);
  });

  test('a bot is told when others spoke since its last turn, and only then', async () => {
    await send('say one');
    await send('@b say two');
    await send('@b say three');
    await send('say four');
    await send('say five');
    expect(inputs.map((i) => i.prompt)).toEqual([
      'say one',
      `${UNSEEN_NOTE}\n\nsay two`,
      'say three',
      `${UNSEEN_NOTE}\n\nsay four`,
      'say five',
    ]);
  });

  test('a conversation with one bot never gets the note', async () => {
    await send('say one', { threadId: 'dm-a', botId: 'a' });
    await send('say two', { threadId: 'dm-a', botId: 'a' });
    expect(inputs.map((i) => i.prompt)).toEqual(['say one', 'say two']);
  });

  test('in a group every member can read the thread, box ticked or not; alone it cannot', async () => {
    expect(textOf((await send('tools')).turnId)).toBe('read_thread');
    expect(textOf((await send('tools', { threadId: 'dm-a', botId: 'a' })).turnId)).toBe('');
    expect(textOf((await send('tools', { threadId: 'dm-reader', botId: 'reader' })).turnId)).toBe('read_thread');
    expect(of('tool.requested')).toEqual([]);
  });

  test('reading the thread gives what everybody said, signed, with who each message was for and the notes posted', async () => {
    await send('say alpha');
    await send('@poster post halfway there');
    const { turnId } = await send('@b read');
    expect(textOf(turnId)).toBe(
      ['User (to A): say alpha', 'A: alpha', 'User (to POSTER): @poster post halfway there', 'POSTER (note): halfway there', 'POSTER: posted', 'User (to B): @b read'].join('\n\n'),
    );
  });
});

describe('delegating inside a group thread', () => {
  test('only members can be asked, and the tool lists only them', async () => {
    const grant = { threadId: 'g-room', turnId: 't', botId: 'boss', rootTurnId: 't', depth: 0, signal: new AbortController().signal };
    const spec = (await gateway.listTools(grant)).find((tool) => tool.name === 'delegate')!;
    expect((spec.inputSchema.properties as { bot: { enum: string[] } }).bot.enum).toEqual(['a', 'b', 'poster', 'careful']);

    const refused = await send('@boss delegate c say x');
    expect(textOf(refused.turnId)).toBe('error: c is not in this conversation');
    expect(of('turn.started')).toHaveLength(1);

    const done = await send('@boss delegate b say from b');
    expect(textOf(done.turnId)).toBe('from b');
    expect(of('turn.started').at(-1)).toMatchObject({ botId: 'b', data: { parentTurnId: done.turnId } });
  });

  test('alone with one bot, delegating reaches any bot, as before', async () => {
    const sent = await send('delegate c say from c', { threadId: 'dm-boss', botId: 'boss' });
    expect(textOf(sent.turnId)).toBe('from c');
  });
});

describe('posting to the thread', () => {
  test('notes are recorded in order, inside the turn, and start nobody else', async () => {
    const { turnId } = await send('@poster post one|@b say two');
    expect(of('bot.posted').map((e) => [e.turnId, e.botId, e.data.text])).toEqual([
      [turnId, 'poster', 'one'],
      [turnId, 'poster', '@b say two'],
    ]);
    expect(of('turn.started')).toHaveLength(1);
    expect(textOf(turnId)).toBe('posted,posted');
    const message = foldThread('g-room', await store.read('g-room')).messages.at(-1)!;
    expect(message.posts.map((p) => p.text)).toEqual(['one', '@b say two']);
    expect(message.tools.map((t) => [t.name, t.status])).toEqual([['post_to_thread', 'ok'], ['post_to_thread', 'ok']]);
  });

  test('a turn posts at most so many notes', async () => {
    const { turnId } = await send(`@poster postmany ${MAX_POSTS_PER_TURN + 1}`);
    expect(of('bot.posted')).toHaveLength(MAX_POSTS_PER_TURN);
    expect(textOf(turnId)).toBe('error: a turn can post at most 10 notes');
    await send(`@poster postmany ${MAX_POSTS_PER_TURN}`);
    expect(of('bot.posted')).toHaveLength(MAX_POSTS_PER_TURN * 2);
  });

  test.each([[''], ['   '], ['x'.repeat(POST_MAX_CHARS + 1)]])('an empty or oversized note is refused', async (note) => {
    const { turnId } = await send(`@poster post ${note}`);
    expect(textOf(turnId)).toMatch(/^error: a note must have between 1 and 4000 characters/);
    expect(of('bot.posted')).toEqual([]);
  });

  test('a note after the turn ended is refused and nothing shows', async () => {
    await send('@poster say done');
    const outcome = await internalTools({ harness, bots: { list: () => bots, get: (id) => bots.find((b) => b.id === id) ?? null }, threads: { get: () => null } }).post_to_thread.run(
      lastGrant!,
      { text: 'late' },
      new AbortController().signal,
    );
    expect(outcome).toEqual({ text: 'the turn has ended', isError: true });
    expect(of('bot.posted')).toEqual([]);
  });

  test('a bot without the tool cannot post', async () => {
    const outcome = await gateway.callTool(
      { threadId: 'g-room', turnId: 't', botId: 'a', rootTurnId: 't', depth: 0, signal: new AbortController().signal },
      'post_to_thread',
      { text: 'x' },
      new AbortController().signal,
    );
    expect(outcome.isError).toBe(true);
    expect(of('bot.posted')).toEqual([]);
  });

  test('marked as sensitive, a note waits for a person', async () => {
    const sending = harness.sendMessage({ threadId: 'g-room', text: '@careful post secret' });
    await until(() => of('tool.approval_needed').length === 1);
    expect(of('bot.posted')).toEqual([]);
    const needed = of('tool.approval_needed')[0]!;
    approvals.decide('g-room', needed.data.toolId, 'approve');
    await sending;
    await harness.idle();
    expect(of('bot.posted').map((e) => e.data.text)).toEqual(['secret']);
    expect(seen.findIndex((e) => e.type === 'tool.approved')).toBeLessThan(seen.findIndex((e) => e.type === 'bot.posted'));
  });
});
