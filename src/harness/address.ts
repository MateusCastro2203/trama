// Who a message in a thread with several bots is for.
// One rule, in the core, so every client of the API behaves the same: a
// message goes to the bot named by `@` at its very start, or to the default.

export type Addressed = { botId: string; text: string } | { error: 'unknown_addressee' | 'empty_message' };

/** Lower case and no accents, one character in for one character out, so positions still match the text. */
const plain = (text: string) =>
  Array.from(text.normalize('NFC'), (char) => char.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().slice(0, 1) || char).join('');

/**
 * `@` followed by the id or the name of a member, whatever the case or the
 * accents. When one name begins another, the longest that matches wins. A
 * mention anywhere else in the text is only text. A mention of nobody is an
 * error and not the default bot: a message sent to the wrong bot in silence is
 * worse than one refused.
 */
export function resolveAddressee(text: string, members: { id: string; name: string }[], defaultBotId: string): Addressed {
  const typed = text.normalize('NFC').trim();
  if (!typed.startsWith('@')) return typed === '' ? { error: 'empty_message' } : { botId: defaultBotId, text: typed };

  const rest = typed.slice(1);
  const flat = plain(rest);
  let best: { botId: string; length: number } | null = null;
  for (const member of members) {
    for (const key of [member.id, member.name]) {
      const wanted = plain(key.trim());
      if (wanted === '' || !flat.startsWith(wanted)) continue;
      // "@coletores" does not name "Coletor": the name must end where the mention ends.
      const next = Array.from(rest)[Array.from(wanted).length];
      if (next !== undefined && /[\p{L}\p{N}_-]/u.test(next)) continue;
      if (best === null || wanted.length > best.length) best = { botId: member.id, length: Array.from(wanted).length };
    }
  }
  if (best === null) return { error: 'unknown_addressee' };
  const said = Array.from(rest).slice(best.length).join('').replace(/^[\s,:]+/, '').trim();
  return said === '' ? { error: 'empty_message' } : { botId: best.botId, text: said };
}
