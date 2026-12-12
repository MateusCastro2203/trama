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

describe('two bots a mention could mean', () => {
  const who = (text: string, list: { id: string; name: string }[]) => {
    const found = resolveAddressee(text, list, 'none');
    return 'error' in found ? found.error : found.botId;
  };

  test('a name wins over the id of another bot: a renamed bot keeps its old id, and a new bot may take that name', () => {
    const list = [
      { id: 'redator', name: 'Escritor' },
      { id: 'redator-2', name: 'Redator' },
    ];
    expect(who('@Redator escreva', list)).toBe('redator-2');
    expect(who('@redator escreva', list)).toBe('redator-2');
    expect(who('@Escritor escreva', list)).toBe('redator');
    expect(who('@redator-2 escreva', list)).toBe('redator-2');
    expect(who('@Redator escreva', [...list].reverse())).toBe('redator-2');
  });

  test('names that differ only by an accent: the one typed exactly wins', () => {
    const list = [
      { id: 'coletor', name: 'Coletor' },
      { id: 'coletor-2', name: 'Colétor' },
    ];
    expect(who('@Colétor oi', list)).toBe('coletor-2');
    expect(who('@colétor oi', list)).toBe('coletor-2');
    expect(who('@Coletor oi', list)).toBe('coletor');
  });

  test('when nothing tells them apart the message is refused, not sent to the first', () => {
    const list = [
      { id: 'x1', name: 'Coletor' },
      { id: 'x2', name: 'Colétor' },
    ];
    expect(who('@Colêtor oi', list)).toBe('unknown_addressee');
    expect(who('@Colêtor oi', [...list].reverse())).toBe('unknown_addressee');
  });
});
