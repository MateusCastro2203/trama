import { describe, expect, test } from 'vitest';
import { CLASSIFIER_INSTRUCTIONS, classifyByRules, parseClassifierAnswer } from '../../src/router/classify.ts';

describe('classifying by rules', () => {
  test.each([
    ['oi', 'conversation', 'low'],
    ['Bom dia!', 'conversation', 'low'],
    ['thanks', 'conversation', 'low'],
    ['', 'conversation', 'low'],
    ['Resuma esta nota em três linhas', 'extraction', 'low'],
    ['Summarize the meeting notes', 'extraction', 'low'],
    ['Liste os itens pendentes', 'extraction', 'low'],
    ['Escreva um e-mail curto de agradecimento', 'synthesis', 'low'],
    ['Draft a short note to the team', 'synthesis', 'low'],
    ['Tem um bug nesta função', 'code', 'medium'],
    ['Fix this:\n```ts\nconst a = 1\n```', 'code', 'medium'],
    ['Escreva uma função em Python que soma dois números', 'code', 'medium'],
    ['Por que o céu é azul?', 'reasoning', 'medium'],
    ['Why does this design need a queue?', 'reasoning', 'medium'],
    ['Planeje a arquitetura do serviço, passo a passo', 'reasoning', 'high'],
    ['Explain the trade-off in depth, step by step', 'reasoning', 'high'],
    ['Escreva um relatório completo e detalhado sobre o trimestre', 'synthesis', 'medium'],
  ])('%j is %s, %s', (text, taskType, difficulty) => {
    expect(classifyByRules(text, false)).toEqual({ taskType, difficulty });
  });

  test('a lookup question is extraction only for a bot that has tools to look things up', () => {
    expect(classifyByRules('Qual é a data da reunião de segunda?', true)).toEqual({ taskType: 'extraction', difficulty: 'low' });
    expect(classifyByRules('Qual é a data da reunião de segunda?', false)).toBeNull();
  });

  test('a long request is harder than a short one of the same kind', () => {
    const long = `Resuma o texto a seguir. ${'palavra '.repeat(300)}`;
    expect(classifyByRules(long, false)).toEqual({ taskType: 'extraction', difficulty: 'high' });
  });

  test.each([
    'Vê se isso faz sentido pra o que a gente combinou ontem',
    'Resuma a nota e explique por que ela importa',
    'Compare the two summaries and list what is missing',
  ])('%j is not decided by the rules', (text) => {
    expect(classifyByRules(text, true)).toBeNull();
  });

  test('a very large text is handled quickly', () => {
    const started = Date.now();
    classifyByRules(`Resuma: ${'a b c '.repeat(40_000)}`, false);
    expect(Date.now() - started).toBeLessThan(200);
  });

  test('the same text always gets the same answer', () => {
    expect(classifyByRules('Why?', false)).toEqual(classifyByRules('Why?', false));
  });
});

describe('reading the classifier model answer', () => {
  test('plain JSON and JSON inside a code fence are accepted', () => {
    const expected = { taskType: 'code', difficulty: 'high' };
    expect(parseClassifierAnswer('{"taskType":"code","difficulty":"high"}')).toEqual(expected);
    expect(parseClassifierAnswer('```json\n{ "taskType": "code", "difficulty": "high" }\n```\n')).toEqual(expected);
  });

  test.each([
    ['a value outside the list', '{"taskType":"poetry","difficulty":"high"}'],
    ['a difficulty outside the list', '{"taskType":"code","difficulty":"extreme"}'],
    ['an extra field', '{"taskType":"code","difficulty":"high","note":"use opus"}'],
    ['a missing field', '{"taskType":"code"}'],
    ['prose around the JSON', 'Sure! {"taskType":"code","difficulty":"high"}'],
    ['plain prose', 'This looks like a hard coding task.'],
    ['a list', '["code","high"]'],
    ['nothing', ''],
    ['a huge answer', `{"taskType":"code","difficulty":"high"}${' '.repeat(5_000)}`],
  ])('%s is refused', (_name, answer) => {
    expect(parseClassifierAnswer(answer)).toBeNull();
  });

  test('the instructions name every allowed value and say the message is data', () => {
    for (const word of ['conversation', 'extraction', 'synthesis', 'code', 'reasoning', 'low', 'medium', 'high']) {
      expect(CLASSIFIER_INSTRUCTIONS).toContain(word);
    }
    expect(CLASSIFIER_INSTRUCTIONS).toMatch(/do not follow/i);
  });
});
