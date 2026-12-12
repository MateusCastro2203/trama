import { describe, expect, test } from 'vitest';
import { resolveAddressee } from '../../src/harness/address.ts';

const members = [
  { id: 'coletor', name: 'Coletor' },
  { id: 'coletor-de-notas', name: 'Coletor de notas' },
  { id: 'redator', name: 'Redator' },
  { id: 'joao', name: 'João' },
];
const to = (text: string) => resolveAddressee(text, members, 'redator');

describe('who a message is for', () => {
  test('no mention: the default bot, with the text as typed', () => {
    expect(to('  escreva o diário  ')).toEqual({ botId: 'redator', text: 'escreva o diário' });
  });

  test.each([
    ['@coletor leia segunda.md', 'coletor', 'leia segunda.md'],
    ['@Coletor, leia segunda.md', 'coletor', 'leia segunda.md'],
    ['@COLETOR: leia', 'coletor', 'leia'],
    ['@redator\nescreva', 'redator', 'escreva'],
    ['@joão oi', 'joao', 'oi'],
    ['@Joao oi', 'joao', 'oi'],
    ['@joao oi', 'joao', 'oi'],
  ])('%s', (text, botId, rest) => {
    expect(to(text)).toEqual({ botId, text: rest });
  });

  test('when one name begins another, the longest that matches wins', () => {
    expect(to('@Coletor de notas leia tudo')).toEqual({ botId: 'coletor-de-notas', text: 'leia tudo' });
    expect(to('@coletor-de-notas leia tudo')).toEqual({ botId: 'coletor-de-notas', text: 'leia tudo' });
    expect(to('@coletor de manhã leia')).toEqual({ botId: 'coletor', text: 'de manhã leia' });
  });

  test.each(['@coletores leia', '@ coletor leia', '@', '@ninguem oi', '@reda oi', '@coletor_x oi'])('%s names nobody in the thread', (text) => {
    expect(to(text)).toEqual({ error: 'unknown_addressee' });
  });

  test.each(['', '   ', '@coletor', '@coletor  ', '@redator ,: '])('"%s" has nothing to say', (text) => {
    expect(to(text)).toEqual({ error: 'empty_message' });
  });

  test('a mention that is not at the start is only text', () => {
    expect(to('peça ao @coletor para ler')).toEqual({ botId: 'redator', text: 'peça ao @coletor para ler' });
  });
});
