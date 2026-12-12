// A conversation with two bots on the real `claude` CLI, so it spends subscription quota.
// Runs only when asked: TRAMA_LIVE=1 pnpm test tests/gateway/group.live.test.ts
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

type Event = { type: string; turnId: string | null; botId: string | null; data: Record<string, unknown> };

describe.skipIf(process.env.TRAMA_LIVE !== '1')('a thread with two bots on the real claude CLI', () => {
  const entry = join(import.meta.dirname, '../../src/api/main.ts');
  const headers = { Authorization: 'Bearer live-secret', 'content-type': 'application/json' };
  let home: string;
  let core: ChildProcess;
  let base: string;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'trama-group-live-'));
    core = spawn(process.execPath, [entry], {
      env: { ...process.env, TRAMA_HOME: home, TRAMA_TOKEN: 'live-secret', TRAMA_PORT: '0', TRAMA_DEFAULT_BOTS: join(import.meta.dirname, '../fixtures/default-bots.json') },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const port = await new Promise<number>((resolve, reject) => {
      let out = '';
      core.stdout!.on('data', (chunk) => {
        out += chunk;
        const match = /^TRAMA_LISTENING (\{.*\})$/m.exec(out);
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

  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const events = async () => ((await (await fetch(`${base}/threads/g-pauta/events`, { headers })).json()) as { events: Event[] }).events;

  async function ask(text: string, timeoutMs = 150_000): Promise<{ botId: string; list: Event[] }> {
    const before = (await events()).length;
    const res = await post('/threads/g-pauta/messages', { text });
    expect(res.status).toBe(202);
    const { turnId, botId } = (await res.json()) as { turnId: string; botId: string };
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const all = await events();
      if (all.some((e) => e.turnId === turnId && (e.type === 'turn.completed' || e.type === 'turn.failed'))) return { botId, list: all.slice(before) };
      if (Date.now() > deadline) throw new Error(`turn did not end: ${JSON.stringify(all.slice(before).map((e) => e.type))}`);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  const textOf = (list: Event[]) => String(list.filter((e) => e.type === 'text.done').at(-1)?.data.text ?? '');

  test('one bot reads a note; the other, with no access to notes, reads the thread, leaves a note and answers from what the first found', async () => {
    const bots = [
      { name: 'Leitor', instructions: 'You answer from the notes, always by reading the note with your tools first. Be brief.', model: 'claude/haiku', mcpServers: ['notes'] },
      {
        name: 'Escritor',
        instructions: 'You write one short sentence from what others found in this conversation. You have no access to the notes. Be brief.',
        model: 'claude/haiku',
        mcpServers: [],
        internalTools: ['post_to_thread'],
      },
    ];
    for (const bot of bots) expect((await post('/bots', bot)).status).toBe(201);
    expect((await post('/threads', { title: 'Pauta', botIds: ['leitor', 'escritor'], defaultBotId: 'leitor' })).status).toBe(201);

    const first = await ask('Read the note segunda.md and tell me the day of the pilot.');
    expect(first.botId).toBe('leitor');
    expect(first.list.at(-1)!.type).toBe('turn.completed');
    expect(textOf(first.list)).toContain('20');

    const second = await ask(
      '@escritor First leave a note in the conversation saying you have started (use post_to_thread). Then write one sentence saying on which day the pilot is.',
    );
    expect(second.botId).toBe('escritor');
    expect(second.list.at(-1)!.type).toBe('turn.completed');
    const used = second.list.filter((e) => e.type === 'tool.requested').map((e) => e.data.name);
    // Never ticked for this bot: in a thread with several bots every member can read it.
    expect(used).toContain('read_thread');
    expect(used).toContain('post_to_thread');
    expect(used.every((name) => name === 'read_thread' || name === 'post_to_thread')).toBe(true);
    const posted = second.list.filter((e) => e.type === 'bot.posted');
    expect(posted.length).toBeGreaterThan(0);
    expect(posted.every((e) => e.botId === 'escritor' && e.turnId === second.list.find((s) => s.type === 'turn.started')!.turnId)).toBe(true);
    // The note did not end the turn, and woke nobody.
    expect(second.list.filter((e) => e.type === 'turn.started')).toHaveLength(1);
    expect(textOf(second.list)).toContain('20');
    console.log(JSON.stringify({ tools: used, notes: posted.map((e) => e.data.text), answer: textOf(second.list) }));
  }, 320_000);
});
