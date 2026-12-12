import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { makeEvent, type CanonicalEvent } from '../../src/core/events.ts';
import { foldThread } from '../../src/core/fold.ts';
import type { ModelTable } from '../../src/router/models.ts';
import { loadRubric } from '../../src/team/example-team.ts';
import { applyRubric, requestCost, turnRecords, type Rubric, type TurnRecord } from '../../src/team/measure.ts';

const flat = (score: number) => ({ conversation: score, extraction: score, synthesis: score, code: score, reasoning: score });
const table: ModelTable = {
  minScore: { low: 1, medium: 2, high: 3 },
  models: [
    { model: 'claude/haiku', costWeight: 1, source: 't', scores: flat(60) },
    { model: 'claude/sonnet', costWeight: 20, source: 't', scores: flat(80) },
  ],
};
const turn = (id: string, parentTurnId: string | null, model: string | null, tokens: [number, number] | null): TurnRecord => ({
  id,
  parentTurnId,
  model,
  usage: tokens ? { inputTokens: tokens[0], outputTokens: tokens[1] } : null,
  classifier: null,
});

describe('the cost of a whole request', () => {
  const team = [
    turn('root', null, 'claude/sonnet', [1000, 500]),
    turn('c1', 'root', 'claude/haiku', [2000, 0]),
    turn('c2', 'root', 'claude/haiku', [1000, 1000]),
    turn('g1', 'c2', 'claude/sonnet', [100, 0]),
    turn('other-root', null, 'claude/sonnet', [9999, 9999]),
    turn('other-child', 'other-root', 'claude/haiku', [9999, 9999]),
  ];

  test('counts the root turn and everything under it, and nothing of another request', () => {
    expect(requestCost(team, 'root', table)).toEqual({
      turns: 4,
      weightSum: 42,
      weightedTokens: 20 * 1.5 + 1 * 2 + 1 * 2 + 20 * 0.1,
      byModel: [
        { model: 'claude/haiku', turns: 2 },
        { model: 'claude/sonnet', turns: 2 },
      ],
      unmeasured: 0,
    });
  });

  test('a turn with no usage recorded still counts as a turn, and is reported as unmeasured', () => {
    const cost = requestCost([turn('root', null, 'claude/haiku', [1000, 0]), turn('c1', 'root', 'claude/sonnet', null)], 'root', table);
    expect(cost).toMatchObject({ turns: 2, weightSum: 21, weightedTokens: 1, unmeasured: 1 });
  });

  test('a model that is not in the table, or a turn that never got one, adds no cost and is unmeasured', () => {
    const cost = requestCost(
      [turn('root', null, 'claude/haiku', [1000, 0]), turn('c1', 'root', 'other/big', [5000, 0]), turn('c2', 'root', null, null)],
      'root',
      table,
    );
    expect(cost).toMatchObject({ turns: 3, weightSum: 1, weightedTokens: 1, unmeasured: 2 });
    expect(cost.byModel).toEqual([
      { model: 'claude/haiku', turns: 1 },
      { model: 'other/big', turns: 1 },
    ]);
  });

  test('what classifying cost goes into the token measure, not into the per-turn one', () => {
    const routed = { ...turn('root', null, 'claude/sonnet', [1000, 0]), classifier: { model: 'claude/haiku', inputTokens: 3000, outputTokens: 0 } };
    expect(requestCost([routed], 'root', table)).toMatchObject({ turns: 1, weightSum: 20, weightedTokens: 20 + 3 });
  });

  test('an unknown root costs nothing', () => {
    expect(requestCost(team, 'nope', table)).toEqual({ turns: 0, weightSum: 0, weightedTokens: 0, byModel: [], unmeasured: 0 });
  });

  test('a turn that is its own ancestor does not loop for ever', () => {
    expect(requestCost([turn('a', 'b', 'claude/haiku', null), turn('b', 'a', 'claude/haiku', null)], 'a', table).turns).toBe(2);
  });
});

describe('turn records from events', () => {
  const ctx = (turnId: string, botId = 'a') => ({ threadId: 'dm-a', turnId, botId });
  const events: CanonicalEvent[] = [
    makeEvent('user.message', { threadId: 'dm-a', turnId: null, botId: null }, { text: 'go' }),
    makeEvent('turn.started', ctx('root'), { engine: 'auto', model: 'auto' }),
    makeEvent('route.decided', ctx('root'), {
      taskType: 'code', difficulty: 'low', classifiedBy: 'model', classifier: { model: 'claude/haiku', inputTokens: 10, outputTokens: 2 },
      candidates: [], chosen: 'claude/haiku', reason: 'cheapest_eligible',
    }),
    makeEvent('route.decided', ctx('root'), {
      taskType: 'code', difficulty: 'low', classifiedBy: 'model', classifier: { model: 'claude/haiku', inputTokens: 10, outputTokens: 2 },
      candidates: [], chosen: 'claude/sonnet', reason: 'retry_after_rate_limit',
    }),
    makeEvent('turn.started', ctx('child', 'b'), { engine: 'claude', model: 'haiku', parentTurnId: 'root', task: 'do' }),
    makeEvent('turn.usage', ctx('child', 'b'), { inputTokens: 5, outputTokens: 6 }),
    makeEvent('turn.completed', ctx('child', 'b'), {}),
    makeEvent('turn.usage', ctx('root'), { inputTokens: 7, outputTokens: 8 }),
    makeEvent('turn.completed', ctx('root'), {}),
  ];

  test('each turn has its parent, the model that answered, its usage and what classifying cost, once', () => {
    expect(turnRecords(events)).toEqual([
      { id: 'root', parentTurnId: null, model: 'claude/sonnet', usage: { inputTokens: 7, outputTokens: 8 }, classifier: { model: 'claude/haiku', inputTokens: 10, outputTokens: 2 } },
      { id: 'child', parentTurnId: 'root', model: 'claude/haiku', usage: { inputTokens: 5, outputTokens: 6 }, classifier: null },
    ]);
  });

  test('the fold keeps the model of each message: fixed, routed, redone, and none for the person', () => {
    const { messages } = foldThread('dm-a', events);
    expect(messages.map((m) => [m.id.length > 10 ? 'user' : m.id, m.model])).toEqual([
      ['user', null],
      ['root', 'claude/sonnet'],
      ['child', 'claude/haiku'],
    ]);
    const waiting = foldThread('dm-a', events.slice(0, 2));
    expect(waiting.messages.at(-1)!.model).toBeNull();
  });
});

describe('the rubric', () => {
  const rubric: Rubric = {
    request: 'x',
    facts: [
      { id: 'pilot', groups: [['piloto'], ['dia 20', 'dia vinte']] },
      { id: 'guests', groups: [['marina'], ['convidados']] },
      { id: 'index', groups: [['indice']] },
      { id: 'room', groups: [['auditorio'], ['14h', '14:00']] },
    ],
    days: ['segunda', 'terca'],
    allowedNames: ['Marina', 'Farol'],
  };

  test('a fact counts when every part of it is in the text, whatever the case, the accents or the wording allowed', () => {
    const result = applyRubric('SEGUNDA: o Piloto sai no dia vinte. A Marina cuida dos convidados. Criamos um ÍNDICE.', rubric);
    expect(result.covered).toEqual([
      { id: 'pilot', matched: 'piloto + dia vinte' },
      { id: 'guests', matched: 'marina + convidados' },
      { id: 'index', matched: 'indice' },
    ]);
    expect(result.missing).toEqual(['room']);
    expect(result.daysCovered).toEqual(['segunda']);
    expect(result.score).toBe(75);
  });

  test('half a fact is not the fact', () => {
    expect(applyRubric('A Marina veio. Temos um auditório.', rubric).covered).toEqual([]);
  });

  test('a name that is not in the notes is listed for a person to check; the score is coverage alone', () => {
    const result = applyRubric('O piloto sai no dia 20 com a Marina e o Roberto, do projeto Farol, e a Carla.', rubric);
    expect(result.unknownNames).toEqual(['Roberto', 'Carla']);
    expect(result.score).toBe(25);
  });

  test('a day of the week, a word that starts a sentence and a repeated name are not unknown names', () => {
    const result = applyRubric('Na Segunda-feira a Marina veio. Depois a Marina saiu, e na Terça voltou. Roberto ligou, e o Roberto ligou de novo.', rubric);
    expect(result.unknownNames).toEqual(['Roberto']);
  });

  test('a heading, a dash, a table cell or a bracket is not a name', () => {
    const text = '# Diário da semana\nSegunda-feira - Reunião com a Marina.\n**Terça-feira** Revisão feita (Migrar depois) | Resumo | "Testar antes"… Até logo.';
    expect(applyRubric(text, rubric).unknownNames).toEqual([]);
  });

  test('an empty text scores zero', () => {
    expect(applyRubric('', rubric)).toMatchObject({ covered: [], missing: ['pilot', 'guests', 'index', 'room'], score: 0 });
  });

  test('the rubric shipped with the app loads, and a text made of the notes themselves scores 100', async () => {
    const shipped = await loadRubric(join(process.cwd(), 'config/example-team-rubric.json'));
    const notes = (
      await Promise.all(['segunda', 'terca', 'quarta', 'quinta', 'sexta'].map((d) => readFile(join(process.cwd(), 'config/notes-sample', `${d}.md`), 'utf8')))
    ).join('\n');
    const result = applyRubric(notes, shipped);
    expect(result.missing).toEqual([]);
    expect(result.daysCovered).toEqual(shipped.days);
    expect(result.unknownNames).toEqual([]);
    expect(result.score).toBe(100);
  });

  test('a faithful diary in other words still covers most of the shipped facts', async () => {
    const shipped = await loadRubric(join(process.cwd(), 'config/example-team-rubric.json'));
    const text =
      'Segunda: o piloto sai no dia 20 e a Marina cuida dos convidados. Terça: fiz code review com o Tiago; a consulta da tela de relatórios está lenta. ' +
      'Quarta: migramos a tabela em ambiente de teste; auditório às 14h. Quinta: criamos um índice; doze convidados confirmados. ' +
      'Sexta: testei o projetor e ele funciona. Cache só após o piloto.';
    expect(applyRubric(text, shipped).missing).toEqual([]);
  });
});
