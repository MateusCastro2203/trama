// The example team: three bots that write a diary of the week from the notes.
// A team is configuration and nothing else. The bots talk through `delegate`,
// like any bots would; this file only reads their description and creates them.

import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type { Rubric } from './measure.ts';
import { BotLimitError, INTERNAL_TOOLS, type BotConfig, type BotInput } from '../registry/registry.ts';

const botSchema = z.strictObject({
  /** The name the others use for it in their instructions, as `{id}`. Not necessarily the id it ends up with. */
  id: z.string().regex(/^[a-z][a-z0-9-]{0,30}$/),
  name: z.string().min(1).max(30),
  instructions: z.string().max(20_000),
  model: z.string().min(1),
  mcpServers: z.array(z.string()),
  internalTools: z.array(z.enum(INTERNAL_TOOLS)),
});
const teamSchema = z.strictObject({ bots: z.array(botSchema).min(1).max(10) });

export type TeamBot = z.infer<typeof botSchema>;
export type TeamFile = { bots: TeamBot[] };
/** A copy of the team: `suffix` goes after each name, `model` replaces each bot's own when not null. */
export type Variant = { suffix: string; model: string | null };

const PLACEHOLDER = /\{([^{}]*)\}/g;
const mentions = (bot: TeamBot) => [...bot.instructions.matchAll(PLACEHOLDER)].map((match) => match[1]!);

/** The bots in an order where each comes after the ones its instructions name. Throws when there is none. */
function inOrder(bots: TeamBot[]): TeamBot[] {
  const done: TeamBot[] = [];
  let left = [...bots];
  while (left.length > 0) {
    const ready = left.filter((bot) => mentions(bot).every((id) => done.some((d) => d.id === id)));
    if (ready.length === 0) throw new Error('team bots name each other in a circle, or name a bot that is not in the team');
    done.push(...ready);
    left = left.filter((bot) => !ready.includes(bot));
  }
  return done;
}

export async function loadExampleTeam(file: string): Promise<TeamFile> {
  const team = teamSchema.parse(JSON.parse(await readFile(file, 'utf8')));
  if (new Set(team.bots.map((bot) => bot.id)).size !== team.bots.length) throw new Error('two team bots have the same id');
  inOrder(team.bots);
  return team;
}

const rubricSchema = z.strictObject({
  request: z.string().min(1),
  facts: z.array(z.strictObject({ id: z.string().min(1), groups: z.array(z.array(z.string().min(1)).min(1)).min(1) })).min(1),
  days: z.array(z.string().min(1)),
  allowedNames: z.array(z.string().min(1)),
});

export async function loadRubric(file: string): Promise<Rubric> {
  return rubricSchema.parse(JSON.parse(await readFile(file, 'utf8')));
}

export type TeamInstall = {
  created: BotConfig[];
  /** Names that were already taken: those bots are used as they are. */
  existing: string[];
  /** Names left out because the bot limit was reached. */
  notCreated: string[];
  /** Bots that were already there and do not name the id a team mate has now. They would delegate to nobody. */
  stale: string[];
  /** Team id -> the id that bot really has. */
  ids: Record<string, string>;
};

/**
 * Creates the bots of a team that are not there yet. A bot is recognized by
 * its name. Each `{id}` in the instructions becomes the id that bot really
 * got, which is why a bot is created after the ones it names.
 */
export async function installTeam(
  team: TeamFile,
  variant: Variant,
  deps: { existing: () => BotConfig[]; create: (input: BotInput) => Promise<BotConfig> },
): Promise<TeamInstall> {
  const nameOf = (bot: TeamBot) => (variant.suffix === '' ? bot.name : `${bot.name} ${variant.suffix}`);
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const result: TeamInstall = { created: [], existing: [], notCreated: [], stale: [], ids: {} };
  let full = false;

  for (const bot of inOrder(team.bots)) {
    const name = nameOf(bot);
    const found = deps.existing().find((existing) => same(existing.name, name));
    if (found) {
      result.ids[bot.id] = found.id;
      continue;
    }
    // A bot whose team mates are missing would be told to delegate to nobody.
    if (full || mentions(bot).some((id) => !Object.hasOwn(result.ids, id))) continue;
    try {
      const created = await deps.create({
        name,
        instructions: bot.instructions.replace(PLACEHOLDER, (_all, id: string) => result.ids[id]!),
        model: variant.model ?? bot.model,
        mcpServers: bot.mcpServers,
        internalTools: bot.internalTools,
      });
      result.created.push(created);
      result.ids[bot.id] = created.id;
    } catch (error) {
      if (!(error instanceof BotLimitError)) throw error;
      full = true;
    }
  }

  // Reported in the order of the file, which is the order a person reads the team in.
  const place = (bot: BotConfig) => team.bots.findIndex((member) => result.ids[member.id] === bot.id);
  result.created.sort((a, b) => place(a) - place(b));
  for (const bot of team.bots) {
    if (result.created.some((created) => created.id === result.ids[bot.id])) continue;
    (Object.hasOwn(result.ids, bot.id) ? result.existing : result.notCreated).push(nameOf(bot));
    // A bot that was already there keeps its instructions. A team mate deleted and created again has another id.
    const instructions = deps.existing().find((existing) => existing.id === result.ids[bot.id])?.instructions ?? '';
    const lost = mentions(bot).some((id) => Object.hasOwn(result.ids, id) && !instructions.includes(`\`${result.ids[id]}\``));
    if (Object.hasOwn(result.ids, bot.id) && lost) result.stale.push(nameOf(bot));
  }
  return result;
}
