// The router with the real `claude` CLI, so it spends subscription quota.
// Runs only when asked: COOKIES_LIVE=1 pnpm test tests/router/router.live.test.ts
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

type Event = { type: string; turnId: string | null; botId: string | null; data: Record<string, unknown> };

describe.skipIf(process.env.COOKIES_LIVE !== '1')('the router with the real claude CLI', () => {
  const entry = join(import.meta.dirname, '../../src/api/main.ts');
  const headers = { Authorization: 'Bearer live-secret', 'content-type': 'application/json' };
  let home: string;
  let core: ChildProcess;
  let base: string;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'cookies-router-live-'));
    core = spawn(process.execPath, [entry], {
      env: { ...process.env, COOKIES_HOME: home, COOKIES_TOKEN: 'live-secret', COOKIES_PORT: '0' },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const port = await new Promise<number>((resolve, reject) => {
      let out = '';
      core.stdout!.on('data', (chunk) => {
        out += chunk;
        const match = /^COOKIES_LISTENING (\{.*\})$/m.exec(out);
        if (match) resolve(JSON.parse(match[1]!).port);
      });
      core.on('exit', (code) => reject(new Error(`core exited with ${code}`)));
    });
    base = `http://127.0.0.1:${port}`;
  }, 30_000);

  afterAll(async () => {
    core?.kill('SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await rm(home, { recursive: true, force: true });
  });

  /** A bot of its own for each test: an earlier conversation changes what a model does. */
  async function freshBot(name: string): Promise<string> {
    const res = await fetch(`${base}/bots`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name, instructions: 'Be brief: at most three lines.', model: 'auto', mcpServers: [] }),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { bot: { id: string } }).bot.id;
  }

  async function ask(botId: string, text: string, timeoutMs = 150_000): Promise<Event[]> {
    const read = async () =>
      ((await (await fetch(`${base}/threads/dm-${botId}/events`, { headers })).json()) as { events: Event[] }).events;
    const before = (await read()).length;
    const res = await fetch(`${base}/threads/dm-${botId}/messages`, { method: 'POST', headers, body: JSON.stringify({ botId, text }) });
    expect(res.status).toBe(202);
    const { turnId } = (await res.json()) as { turnId: string };
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const all = await read();
      if (all.some((e) => e.turnId === turnId && (e.type === 'turn.completed' || e.type === 'turn.failed'))) return all.slice(before);
      if (Date.now() > deadline) throw new Error(`turn did not end: ${JSON.stringify(all.slice(before).map((e) => e.type))}`);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  const route = (list: Event[]) => list.find((e) => e.type === 'route.decided')!.data as {
    chosen: string;
    classifiedBy: string;
    taskType: string;
    difficulty: string;
    classifier?: { model: string; inputTokens: number; outputTokens: number };
  };
  /** What was measured, for whoever runs this by hand: COOKIES_LIVE_LOG=<file>. */
  const note = (line: string) => {
    if (process.env.COOKIES_LIVE_LOG) appendFileSync(process.env.COOKIES_LIVE_LOG, `${line}\n`);
  };
  const text = (list: Event[]) => String(list.find((e) => e.type === 'text.done')?.data.text ?? '');

  test('a greeting and a hard request are answered by different models', async () => {
    const bot = await freshBot('Facil Dificil');
    const easy = await ask(bot, 'oi');
    expect(easy.at(-1)!.type).toBe('turn.completed');
    expect(route(easy)).toMatchObject({ chosen: 'claude/haiku', classifiedBy: 'rules' });

    const hard = await ask(bot, 'Planeje a arquitetura de um serviço de filas, passo a passo. No máximo cinco linhas.');
    expect(hard.at(-1)!.type).toBe('turn.completed');
    expect(route(hard)).toMatchObject({ taskType: 'reasoning', difficulty: 'high', classifiedBy: 'rules' });
    expect(route(hard).chosen).not.toBe('claude/haiku');
    expect(text(hard).length).toBeGreaterThan(20);
    note(`easy: ${JSON.stringify(route(easy))}\nhard: ${JSON.stringify(route(hard))}\nhard answer: ${text(hard)}`);
  }, 320_000);

  test('a message the rules do not decide is classified by the cheapest model, and the cost is recorded', async () => {
    const bot = await freshBot('Ambiguo');
    const list = await ask(bot, 'Vê se isso faz sentido pra o que a gente combinou ontem');
    expect(list.at(-1)!.type).toBe('turn.completed');
    const decided = route(list);
    note(`unclear: ${JSON.stringify(decided)}`);
    expect(decided.classifiedBy).toBe('model');
    expect(decided.classifier!.model).toBe('claude/haiku');
    expect(decided.classifier!.outputTokens).toBeGreaterThan(0);
    // Nothing of the classification leaks into the conversation.
    expect(list.filter((e) => e.type === 'turn.usage')).toHaveLength(1);
    expect(text(list)).not.toContain('taskType');
  }, 200_000);

  test('the conversation keeps its context when the next message goes to another model', async () => {
    const bot = await freshBot('Memoria');
    const first = await ask(bot, 'oi, guarde a palavra abacate');
    expect(first.at(-1)!.type).toBe('turn.completed');
    const second = await ask(bot, 'Por que eu pedi para guardar uma palavra? Diga qual palavra era.');
    expect(second.at(-1)!.type).toBe('turn.completed');
    note(`context: ${route(first).chosen} then ${route(second).chosen}: ${text(second)}`);
    expect(route(second).chosen).not.toBe(route(first).chosen);
    expect(text(second).toLowerCase()).toContain('abacate');
  }, 320_000);
});
