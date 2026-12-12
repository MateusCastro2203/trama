import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { ModelTable } from '../../src/router/models.ts';
import { renderReport, runVariant, withCore, type VariantResult } from '../../src/team/compare.ts';
import { loadExampleTeam } from '../../src/team/example-team.ts';
import type { Rubric } from '../../src/team/measure.ts';

const flat = { conversation: 1, extraction: 1, synthesis: 1, code: 1, reasoning: 1 };
const table: ModelTable = { minScore: { low: 1, medium: 1, high: 1 }, models: [{ model: 'fake/fast', costWeight: 2, source: 't', scores: flat }] };
const rubric: Rubric = {
  request: 'Monte o diário',
  facts: [
    { id: 'pilot', groups: [['piloto'], ['dia 20']] },
    { id: 'room', groups: [['auditorio']] },
  ],
  days: ['segunda'],
  allowedNames: ['Marina'],
};
const variant = { suffix: 'teste', model: 'fake/fast' };
const script = {
  delayMs: 0,
  replies: [
    {
      match: '^Monte',
      chunks: ['Diário. '],
      calls: [
        { tool: 'delegate', arguments: { bot: 'coletor-teste', task: 'Read the note segunda.md' } },
        { tool: 'delegate', arguments: { bot: 'redator-teste', task: 'write the diary' } },
      ],
    },
    { match: '^Read the note', chunks: ['Segunda: piloto no dia 20.'] },
    { match: '^write', chunks: ['Segunda: a Marina marcou o piloto para o dia 20.'] },
    { match: '^quebra', chunks: ['x'], error: 'scripted failure' },
  ],
};

let dir: string;
let env: Record<string, string>;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cookies-compare-'));
  await writeFile(join(dir, 'script.json'), JSON.stringify(script));
  env = { COOKIES_FAKE_SCRIPT: join(dir, 'script.json') };
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('running one variant of the team against a core', () => {
  test('creates the bots of the variant, sends the request and measures the whole of it', async () => {
    const team = await loadExampleTeam(join(process.cwd(), 'config/example-team.json'));
    await withCore({ home: join(dir, 'home'), env }, async (api) => {
      const result = await runVariant(api, variant, team, rubric, table, { pollMs: 20 });
      expect(result.failed).toBeNull();
      expect(result.text).toContain('Marina marcou o piloto');
      expect(result.cost).toMatchObject({ turns: 3, weightSum: 6, byModel: [{ model: 'fake/fast', turns: 3 }] });
      expect(result.rubric).toMatchObject({ covered: [{ id: 'pilot', matched: 'piloto + dia 20' }], missing: ['room'], score: 50 });
      expect(result.seconds).toBeGreaterThanOrEqual(0);

      const bots = ((await (await fetch(`${api.base}/bots`, { headers: { Authorization: `Bearer ${api.token}` } })).json()) as { bots: { id: string; model: string }[] }).bots;
      expect(bots.filter((bot) => bot.id.endsWith('-teste')).map((bot) => [bot.id, bot.model]).sort()).toEqual([
        ['coletor-teste', 'fake/fast'],
        ['pauteiro-teste', 'fake/fast'],
        ['redator-teste', 'fake/fast'],
      ]);

      // A second run reuses the bots and measures only its own request.
      const again = await runVariant(api, variant, team, rubric, table, { pollMs: 20 });
      expect(again.cost.turns).toBe(3);
    });
  }, 30_000);

  test('a request that fails is reported, with what it cost until then, and nothing is thrown', async () => {
    const team = await loadExampleTeam(join(process.cwd(), 'config/example-team.json'));
    await withCore({ home: join(dir, 'home'), env }, async (api) => {
      const result = await runVariant(api, variant, team, { ...rubric, request: 'quebra' }, table, { pollMs: 20 });
      expect(result.failed).toBe('scripted failure');
      expect(result.cost.turns).toBe(1);
      expect(result.rubric.score).toBe(0);
    });
  }, 30_000);

  test('a request that never ends is given up on', async () => {
    const team = await loadExampleTeam(join(process.cwd(), 'config/example-team.json'));
    await writeFile(join(dir, 'script.json'), JSON.stringify({ delayMs: 5_000, replies: [{ match: '.', chunks: ['a', 'b', 'c'] }] }));
    await withCore({ home: join(dir, 'home'), env }, async (api) => {
      const result = await runVariant(api, variant, team, rubric, table, { pollMs: 20, timeoutMs: 300 });
      expect(result.failed).toBe('timed out after 0.3 s');
    });
  }, 30_000);

  test('a core that cannot be reached is a failure of the variant, not a crash', async () => {
    const team = await loadExampleTeam(join(process.cwd(), 'config/example-team.json'));
    const result = await runVariant({ base: 'http://127.0.0.1:1', token: 'x' }, variant, team, rubric, table);
    expect(result.failed).toMatch(/fetch failed|ECONNREFUSED/);
    expect(result).toMatchObject({ text: '', cost: { turns: 0 } });
  });
});

describe('the core started for a comparison', () => {
  test('is stopped when the work is done, and also when the work throws', async () => {
    let pid = 0;
    await withCore({ home: join(dir, 'home-a'), env }, async (_api, child) => {
      pid = child.pid!;
      expect(alive(pid)).toBe(true);
    });
    expect(alive(pid)).toBe(false);

    await expect(
      withCore({ home: join(dir, 'home-b'), env }, async (_api, child) => {
        pid = child.pid!;
        throw new Error('work failed');
      }),
    ).rejects.toThrow('work failed');
    expect(alive(pid)).toBe(false);
  }, 30_000);

  test('is stopped when the process that started it is killed outright', async () => {
    const holder = spawn(process.execPath, [join(import.meta.dirname, '../fixtures/core-holder.ts'), join(dir, 'home'), join(dir, 'script.json')], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const pid = await new Promise<number>((resolve) => {
      let out = '';
      holder.stdout.on('data', (chunk) => {
        out += String(chunk);
        const match = /CORE_PID (\d+)/.exec(out);
        if (match) resolve(Number(match[1]));
      });
    });
    expect(alive(pid)).toBe(true);
    holder.kill('SIGKILL');
    for (let i = 0; i < 100 && alive(pid); i += 1) await new Promise((r) => setTimeout(r, 50));
    const stopped = !alive(pid);
    if (!stopped) process.kill(pid, 'SIGKILL');
    expect(stopped).toBe(true);
  }, 30_000);

  test('a core that does not start is reported with what it said', async () => {
    await expect(withCore({ home: join(dir, 'home'), env: { COOKIES_FAKE_SCRIPT: join(dir, 'missing.json') } }, async () => {})).rejects.toThrow(/core did not start/);
  }, 30_000);
});

describe('the report', () => {
  const result = (change: Partial<VariantResult>): VariantResult => ({
    text: 'Segunda: piloto no dia 20.',
    cost: { turns: 7, weightSum: 9, weightedTokens: 31.26, byModel: [{ model: 'claude/haiku', turns: 6 }, { model: 'claude/sonnet', turns: 1 }], unmeasured: 0 },
    rubric: { covered: [{ id: 'pilot', matched: 'piloto + dia 20' }], missing: ['room'], daysCovered: ['segunda'], unknownNames: [], score: 50 },
    seconds: 27.4,
    failed: null,
    ...change,
  });
  const report = renderReport({
    date: '2026-12-12',
    cliVersion: '2.1.345',
    request: rubric.request,
    fixedModel: 'claude/fable',
    facts: 2,
    results: {
      auto: result({}),
      fixed: result({
        cost: { turns: 7, weightSum: 560, weightedTokens: 2500.5, byModel: [{ model: 'claude/fable', turns: 7 }], unmeasured: 1 },
        rubric: { covered: [], missing: ['pilot', 'room'], daysCovered: [], unknownNames: ['Roberto'], score: 0 },
        failed: 'the model hit its rate limit',
        text: '',
      }),
    },
  });

  test('puts the two variants side by side: turns, both costs, time, score', () => {
    expect(report).toContain('| Turnos | 7 | 7 |');
    expect(report).toContain('| Custo: soma dos pesos por turno | 9 | 560 |');
    expect(report).toContain('| Custo: peso × mil tokens | 31,3 | 2500,5 |');
    expect(report).toContain('| Modelos | claude/haiku ×6, claude/sonnet ×1 | claude/fable ×7 |');
    expect(report).toContain('| Fatos cobertos | 1 de 2 | 0 de 2 |');
    expect(report).toContain('| Nota da rubrica | 50 | 0 |');
    expect(report).toContain('| Tempo | 27,4 s | 27,4 s |');
    expect(report).toContain('| Turnos sem uso registrado | 0 | 1 |');
  });

  test('says what failed, what was matched, what was missing and which names were made up', () => {
    expect(report).toContain('the model hit its rate limit');
    expect(report).toContain('`pilot`: piloto + dia 20');
    expect(report).toContain('Faltaram: `pilot`, `room`');
    expect(report).toContain('Roberto');
  });

  test('carries its own limits: one sample, coverage is not quality, weights are not what the subscription charges', () => {
    expect(report).toContain('uma rodada por variante');
    expect(report).toContain('não mede se o texto é bom');
    expect(report).toContain('não confere quem fez o quê');
    expect(report).toContain('Notas iguais não querem dizer textos iguais');
    expect(report).toContain('Nomes a conferir');
    expect(report).not.toContain('Nenhum nome fora das notas');
    expect(report).toContain('não é o que a assinatura cobra');
    expect(report).toContain('2026-12-12');
    expect(report).toContain('2.1.345');
  });
});
