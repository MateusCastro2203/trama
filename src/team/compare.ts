// Runs the example team on a core, as any client of the HTTP API would, and
// measures what the request cost and how much of the notes the answer covers.
// The comparison (the team in `auto` against the team fixed on one model) is
// two such runs and a report.

import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import type { CanonicalEvent } from '../core/events.ts';
import { BotLimitError, type BotConfig, type BotInput } from '../registry/registry.ts';
import type { ModelTable } from '../router/models.ts';
import { installTeam, type TeamFile, type Variant } from './example-team.ts';
import { applyRubric, requestCost, turnRecords, type RequestCost, type Rubric, type RubricResult } from './measure.ts';

export type ApiAccess = { base: string; token: string };

export type VariantResult = {
  /** The answer of the coordinator. Empty when there was none. */
  text: string;
  cost: RequestCost;
  rubric: RubricResult;
  seconds: number;
  /** Why the request did not end well, in the words of whoever failed. Null when it did. */
  failed: string | null;
};

const MAIN = join(import.meta.dirname, '../api/main.ts');
const START_TIMEOUT_MS = 20_000;
const STOP_TIMEOUT_MS = 5_000;

/**
 * Starts a core on `home`, hands its address to `work` and stops it when the
 * work ends, also when it throws.
 */
export async function withCore<T>(
  options: { home: string; env?: Record<string, string> },
  work: (api: ApiAccess, child: ChildProcess) => Promise<T>,
): Promise<T> {
  const token = crypto.randomUUID();
  const child = spawn(process.execPath, [MAIN], {
    // The core watches its stdin: if this process dies in any way, even killed outright, the pipe closes and the core leaves too.
    env: { ...process.env, COOKIES_HOME: options.home, COOKIES_TOKEN: token, COOKIES_PORT: '0', COOKIES_EXIT_WITH_PARENT: '1', ...options.env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  let said = '';
  child.stderr.on('data', (chunk) => (said = (said + String(chunk)).slice(-2000)));
  try {
    const port = await new Promise<number>((resolve, reject) => {
      let out = '';
      const giveUp = setTimeout(() => reject(new Error('core did not start: no address after 20 s')), START_TIMEOUT_MS);
      child.stdout.on('data', (chunk) => {
        out += String(chunk);
        const match = /^COOKIES_LISTENING (\{.*\})$/m.exec(out);
        if (!match) return;
        clearTimeout(giveUp);
        resolve((JSON.parse(match[1]!) as { port: number }).port);
      });
      void exited.then(() => {
        clearTimeout(giveUp);
        reject(new Error(`core did not start: ${said.trim().split('\n').at(-1) ?? 'it exited'}`));
      });
    });
    return await work({ base: `http://127.0.0.1:${port}`, token }, child);
  } finally {
    child.kill('SIGTERM');
    const forced = setTimeout(() => child.kill('SIGKILL'), STOP_TIMEOUT_MS);
    await exited;
    clearTimeout(forced);
  }
}

const NO_COST: RequestCost = { turns: 0, weightSum: 0, weightedTokens: 0, byModel: [], unmeasured: 0 };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Creates the bots of one variant of the team if they are not there, sends the
 * request of the rubric to the coordinator (the first bot of the team file),
 * waits for the end and measures. A failure is part of the result: it never throws.
 */
export async function runVariant(
  api: ApiAccess,
  variant: Variant,
  team: TeamFile,
  rubric: Rubric,
  table: ModelTable,
  options: { pollMs?: number; timeoutMs?: number } = {},
): Promise<VariantResult> {
  const { pollMs = 1000, timeoutMs = 15 * 60_000 } = options;
  const headers = { Authorization: `Bearer ${api.token}`, 'content-type': 'application/json' };
  const started = Date.now();
  let events: CanonicalEvent[] = [];
  let turnId: string | null = null;

  const measured = (failed: string | null): VariantResult => {
    const text = events.flatMap((e) => (e.type === 'text.done' && e.turnId === turnId ? [e.data.text] : [])).at(-1) ?? '';
    return {
      text,
      cost: turnId === null ? { ...NO_COST } : requestCost(turnRecords(events), turnId, table),
      rubric: applyRubric(text, rubric),
      seconds: (Date.now() - started) / 1000,
      failed,
    };
  };

  try {
    const bots = ((await (await fetch(`${api.base}/bots`, { headers })).json()) as { bots: BotConfig[] }).bots;
    const install = await installTeam(team, variant, {
      existing: () => bots,
      create: async (input: BotInput) => {
        const res = await fetch(`${api.base}/bots`, { method: 'POST', headers, body: JSON.stringify(input) });
        const body = (await res.json()) as { bot?: BotConfig; error?: string; field?: string };
        if (res.status === 409 && body.error === 'bot_limit') throw new BotLimitError();
        if (!body.bot) throw new Error(`could not create ${input.name}: ${res.status} ${body.error ?? ''} ${body.field ?? ''}`.trim());
        bots.push(body.bot);
        return body.bot;
      },
    });
    if (install.notCreated.length > 0) return measured(`the bot limit was reached; not created: ${install.notCreated.join(', ')}`);

    const coordinator = install.ids[team.bots[0]!.id]!;
    const thread = `${api.base}/threads/dm-${coordinator}`;
    const sent = await fetch(`${thread}/messages`, { method: 'POST', headers, body: JSON.stringify({ botId: coordinator, text: rubric.request }) });
    const answer = (await sent.json()) as { turnId?: string; error?: string };
    if (!answer.turnId) return measured(`the request was not accepted: ${sent.status} ${answer.error ?? ''}`.trim());
    turnId = answer.turnId;

    for (;;) {
      events = ((await (await fetch(`${thread}/events`, { headers })).json()) as { events: CanonicalEvent[] }).events;
      const end = events.find((e) => e.turnId === turnId && (e.type === 'turn.completed' || e.type === 'turn.failed'));
      if (end) return measured(end.type === 'turn.failed' ? end.data.message : null);
      if (Date.now() - started > timeoutMs) {
        await fetch(`${api.base}/turns/${turnId}/cancel`, { method: 'POST', headers }).catch(() => {});
        return measured(`timed out after ${timeoutMs / 1000} s`);
      }
      await pause(pollMs);
    }
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? `: ${error.cause.message}` : '';
    return measured(`${error instanceof Error ? error.message : String(error)}${cause}`);
  }
}

/** Numbers the way the report is written, in Portuguese: one decimal, with a comma, only when there is one. */
const number = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(1).replace('.', ','));
const models = (cost: RequestCost) => cost.byModel.map((row) => `${row.model} ×${row.turns}`).join(', ') || '—';
const ids = (list: string[]) => list.map((id) => `\`${id}\``).join(', ');

export function renderReport(input: {
  date: string;
  cliVersion: string;
  request: string;
  fixedModel: string;
  /** How many facts the rubric has. */
  facts: number;
  results: { auto: VariantResult; fixed: VariantResult };
}): string {
  const { auto, fixed } = input.results;
  const row = (label: string, value: (result: VariantResult) => string) => `| ${label} | ${value(auto)} | ${value(fixed)} |`;
  const detail = (title: string, result: VariantResult) =>
    [
      `### ${title}`,
      '',
      result.failed === null ? 'O pedido terminou.' : `**O pedido não terminou bem:** ${result.failed}`,
      '',
      'Fatos encontrados, com o trecho que casou:',
      '',
      ...(result.rubric.covered.length > 0 ? result.rubric.covered.map((fact) => `- \`${fact.id}\`: ${fact.matched}`) : ['- nenhum']),
      '',
      result.rubric.missing.length > 0 ? `Faltaram: ${ids(result.rubric.missing)}.` : 'Não faltou nenhum fato.',
      result.rubric.unknownNames.length > 0
        ? `Nomes a conferir (palavras com maiúscula no meio da frase que não estão nas notas): ${result.rubric.unknownNames.join(', ')}.`
        : 'Nomes a conferir: nenhum detectado.',
      '',
      'Texto entregue:',
      '',
      ...(result.text === '' ? ['> (vazio)'] : result.text.split('\n').map((line) => `> ${line}`)),
      '',
    ].join('\n');

  return [
    `# Time de exemplo: \`auto\` contra fixo em \`${input.fixedModel}\``,
    '',
    `Rodado em ${input.date}, com o CLI \`claude\` ${input.cliVersion}. Pedido enviado ao coordenador das duas variantes:`,
    '',
    `> ${input.request}`,
    '',
    '## Resultado',
    '',
    `| | Time em \`auto\` | Time fixo em \`${input.fixedModel}\` |`,
    '|---|---|---|',
    row('Turnos', (r) => String(r.cost.turns)),
    row('Modelos', (r) => models(r.cost)),
    row('Custo: soma dos pesos por turno', (r) => number(r.cost.weightSum)),
    row('Custo: peso × mil tokens', (r) => number(r.cost.weightedTokens)),
    row('Turnos sem uso registrado', (r) => String(r.cost.unmeasured)),
    row('Tempo', (r) => `${number(Math.round(r.seconds * 10) / 10)} s`),
    row('Fatos cobertos', (r) => `${r.rubric.covered.length} de ${input.facts}`),
    row('Dias citados', (r) => String(r.rubric.daysCovered.length)),
    row('Nomes a conferir', (r) => String(r.rubric.unknownNames.length)),
    row('Nota da rubrica', (r) => String(r.rubric.score)),
    row('Terminou', (r) => (r.failed === null ? 'sim' : 'não')),
    '',
    '## Como ler',
    '',
    '- **É uma amostra:** uma rodada por variante. Outra rodada pode dar outro número; nada aqui é estatística.',
    '- **A rubrica mede cobertura:** um fato conta quando as palavras dele aparecem em qualquer lugar do texto. Ela não confere quem fez o quê, não vê número ou evento inventado e não mede se o texto é bom. A nota é só a parte dos fatos cobertos.',
    '- **Notas iguais não querem dizer textos iguais:** quando as duas variantes cobrem todos os fatos, a rubrica não separa mais nada. A diferença, se houver, está nos textos abaixo.',
    '- **Nomes a conferir** é uma lista para uma pessoa olhar, não uma prova de invenção: pega só palavra com maiúscula no meio da frase.',
    '- **O custo é relativo:** o peso de cada modelo vem da tabela `models.yaml`, que usa a razão entre preços de lista tirados de páginas de terceiros. Ele não é o que a assinatura cobra.',
    '- **Peso × mil tokens** soma entrada e saída com o mesmo peso e inclui as chamadas de classificação do roteador; a soma dos pesos por turno não inclui.',
    '- **O tempo** inclui criar os bots, e a primeira variante roda com o núcleo recém-aberto.',
    '- Um turno sem uso registrado conta como turno e soma zero no custo por tokens.',
    '',
    '## Detalhe',
    '',
    detail('Time em `auto`', auto),
    detail(`Time fixo em \`${input.fixedModel}\``, fixed),
  ].join('\n');
}
