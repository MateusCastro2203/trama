// Export and import: the bots and the connectors the person added, in one
// file. No conversation goes in it, and no value of a connector's variable:
// only the names of the variables, so the person knows what to fill in again.
//
// Importing creates bots and nothing else. A connector in the file is never
// added from here: adding one makes a command runnable, and that goes through
// the shell's native box, one connector at a time.

import { z } from 'zod';
import { isAvatar } from '../registry/avatars.ts';
import { MCP_SERVER_NAME_RE } from '../registry/mcp-catalog.ts';
import { AUTO_MODEL, BotLimitError, INTERNAL_TOOLS, InvalidBotError, MAX_BOTS, MAX_INSTRUCTIONS_CHARS, MAX_NAME_CHARS, MAX_SENSITIVE_TOOLS, TOOL_SEPARATOR, type BotConfig, type BotInput } from '../registry/registry.ts';
import { MAX_MCP_ARGS, MAX_MCP_ENV, MAX_MCP_SPEC_CHARS, MAX_USER_MCP_SERVERS, type McpServerInfo } from '../registry/user-mcp.ts';

const BOT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

const botSchema = z.strictObject({
  /** The id the bot had where it was exported. Here it may get another one. */
  id: z.string().regex(BOT_ID),
  name: z.string().min(1).max(MAX_NAME_CHARS),
  instructions: z.string().max(MAX_INSTRUCTIONS_CHARS),
  model: z.string().min(1).max(100),
  mcpServers: z.array(z.string().regex(MCP_SERVER_NAME_RE)).max(50),
  internalTools: z.array(z.enum(INTERNAL_TOOLS)),
  sensitiveTools: z.array(z.string().min(1).max(120)).max(MAX_SENSITIVE_TOOLS),
  allowedEngines: z.array(z.string().min(1).max(40)).max(20),
  avatar: z.string().max(40).optional(),
});

const connectorSchema = z.strictObject({
  name: z.string().regex(MCP_SERVER_NAME_RE),
  description: z.string().max(200),
  command: z.string().min(1).max(MAX_MCP_SPEC_CHARS),
  args: z.array(z.string().max(MAX_MCP_SPEC_CHARS)).max(MAX_MCP_ARGS),
  /** Names only. A value is typed again by the person, in the window, and confirmed in the shell's box. */
  envNames: z.array(z.string().min(1).max(100)).max(MAX_MCP_ENV),
});

const fileSchema = z.strictObject({
  format: z.literal('trama-export'),
  version: z.literal(1),
  exportedAt: z.iso.datetime(),
  bots: z.array(botSchema).max(MAX_BOTS),
  connectors: z.array(connectorSchema).max(MAX_USER_MCP_SERVERS),
});

export type TransferFile = z.infer<typeof fileSchema>;
export type TransferBot = TransferFile['bots'][number];
export type TransferConnector = TransferFile['connectors'][number];

export class InvalidTransferError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidTransferError';
  }
}

/** What stands where an argument was taken out. The person types the real one again when adding the connector. */
export const REMOVED_ARG = '<removed: looked like a secret>';
const SECRET_FLAG = /^--?[\w-]*(key|token|secret|password|passwd|pwd|auth|credential|bearer)(?![a-z])[\w-]*$/i;
const SECRET_PAIR = /^(--?[\w-]*(?:key|token|secret|password|passwd|pwd|auth|credential|bearer)(?![a-z])[\w-]*=)./i;
const SECRET_SHAPE = /^(sk-|ghp_|gho_|ghs_|github_pat_|glpat-|xox[abprs]-|AKIA|eyJ)[\w.-]{10,}|^[a-z][a-z0-9+.-]*:\/\/[^/@\s]*:[^/@\s]*@|\b(bearer|basic)\s+\S|^authorization:/i;
/** Long, one piece, letters and digits mixed, not a path or a package: more likely a key than a word. */
const OPAQUE = /^(?=.*[A-Za-z])(?=.*\d)[A-Za-z0-9+_=-]{40,}$/;

/**
 * A connector's arguments for the export file, without the ones that look
 * like a secret. A guess, on purpose wide: a variable is the place for a
 * secret, and a variable's value never goes in the file.
 */
function withoutSecrets(args: string[]): string[] {
  return args.map((arg, index) => {
    const pair = SECRET_PAIR.exec(arg);
    if (pair) return `${pair[1]}${REMOVED_ARG}`;
    if (SECRET_SHAPE.test(arg) || OPAQUE.test(arg)) return REMOVED_ARG;
    const before = index > 0 ? args[index - 1]! : '';
    return SECRET_FLAG.test(before) && !arg.startsWith('-') ? REMOVED_ARG : arg;
  });
}

export function exportOf(source: { bots: BotConfig[]; servers: McpServerInfo[]; now: Date }): TransferFile {
  return {
    format: 'trama-export',
    version: 1,
    exportedAt: source.now.toISOString(),
    bots: source.bots.map((bot) => ({
      id: bot.id,
      name: bot.name,
      instructions: bot.instructions,
      model: bot.model,
      mcpServers: [...bot.mcpServers],
      internalTools: [...bot.internalTools],
      sensitiveTools: [...bot.sensitiveTools],
      allowedEngines: [...bot.allowedEngines],
      ...(bot.avatar === undefined ? {} : { avatar: bot.avatar }),
    })),
    connectors: source.servers.flatMap((server) =>
      server.builtIn ? [] : [{ name: server.name, description: server.description.pt, command: server.command, args: withoutSecrets(server.args), envNames: [...server.envNames] }],
    ),
  };
}

/** Reads what a person handed in. Strict: an unknown field is a refusal, not something to skip. */
export function parseTransfer(raw: unknown): TransferFile {
  const parsed = fileSchema.safeParse(raw);
  if (!parsed.success) throw new InvalidTransferError('not a Trama export file, or one this version cannot read');
  const file = parsed.data;
  if (new Set(file.bots.map((bot) => bot.id)).size !== file.bots.length) throw new InvalidTransferError('two bots in the file have the same id');
  if (new Set(file.bots.map((bot) => bot.name.trim().toLowerCase())).size !== file.bots.length) throw new InvalidTransferError('two bots in the file have the same name');
  if (new Set(file.connectors.map((connector) => connector.name)).size !== file.connectors.length) throw new InvalidTransferError('two connectors in the file have the same name');
  return file;
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export type TransferPreview = {
  /** `missingConnectors`: what the bot names that this computer does not have. It would come in without them. */
  bots: {
    name: string;
    exists: boolean;
    model: string;
    missingConnectors: string[];
    /** What the person would be creating: importing a bot is taking in instructions someone else wrote. */
    instructions: string;
    connectors: string[];
    internalTools: string[];
    /** The file's approval marks. Empty means the bot asks only where a connector always asks. */
    asksFirst: string[];
  }[];
  connectors: (TransferConnector & { present: boolean })[];
};

/** What importing the file would meet here. Changes nothing. */
export function previewTransfer(file: TransferFile, here: { bots: BotConfig[]; servers: McpServerInfo[] }): TransferPreview {
  return {
    bots: file.bots.map((bot) => ({ name: bot.name, exists: here.bots.some((mine) => sameName(mine.name, bot.name)), model: bot.model,
      missingConnectors: [...new Set(bot.mcpServers)].filter((name) => !here.servers.some((mine) => mine.name === name)),
      instructions: bot.instructions,
      connectors: [...new Set(bot.mcpServers)],
      internalTools: [...bot.internalTools],
      asksFirst: [...new Set(bot.sensitiveTools)],
    })),
    connectors: file.connectors.map((connector) => ({ ...connector, present: here.servers.some((mine) => mine.name === connector.name) })),
  };
}

export type TransferImport = {
  created: BotConfig[];
  /** Names that were already taken: those bots are left as they are. */
  existing: string[];
  /** Names left out because the bot limit was reached. */
  notCreated: string[];
  /** Bots the registry would not take, with the field it refused. */
  refused: { name: string; field: string }[];
  /** Bots that came in without something they had: a connector that is not here, a model this computer does not have. */
  changed: { name: string; missingConnectors: string[]; modelReplaced: string | null }[];
};

type ImportDeps = {
  existing: () => BotConfig[];
  engines: () => Record<string, string[]>;
  /** Names of the connectors this computer has. */
  servers: () => string[];
  create: (input: BotInput) => Promise<BotConfig>;
  update: (id: string, input: BotInput) => Promise<BotConfig>;
};

const inputOf = (bot: BotConfig): BotInput => ({
  name: bot.name,
  instructions: bot.instructions,
  model: bot.model,
  mcpServers: bot.mcpServers,
  internalTools: bot.internalTools,
  sensitiveTools: bot.sensitiveTools,
  allowedEngines: bot.allowedEngines,
  avatar: bot.avatar,
});

/**
 * Creates the bots of the file that are not here yet; a bot is recognized by
 * its name. What this computer does not have is left out of the bot and
 * reported. Bots name each other by id between backticks: where a bot got
 * another id here, the bots that came with it are told the new one.
 */
export async function importBots(file: TransferFile, deps: ImportDeps): Promise<TransferImport> {
  const result: TransferImport = { created: [], existing: [], notCreated: [], refused: [], changed: [] };
  /** Id in the file -> the id that bot has here. */
  const ids = new Map<string, string>();
  let full = false;

  for (const bot of file.bots) {
    const found = deps.existing().find((mine) => sameName(mine.name, bot.name));
    if (found) {
      result.existing.push(bot.name);
      ids.set(bot.id, found.id);
      continue;
    }
    if (full) {
      result.notCreated.push(bot.name);
      continue;
    }

    const engines = deps.engines();
    const servers = deps.servers();
    const cut = bot.model.indexOf('/');
    const modelHere = bot.model === AUTO_MODEL || (cut > 0 && Object.hasOwn(engines, bot.model.slice(0, cut)) && engines[bot.model.slice(0, cut)]!.includes(bot.model.slice(cut + 1)));
    const mcpServers = [...new Set(bot.mcpServers)].filter((name) => servers.includes(name));
    const missingConnectors = [...new Set(bot.mcpServers)].filter((name) => !servers.includes(name));
    // An approval mark on something the bot no longer has would be refused by the registry.
    const sensitiveTools = [...new Set(bot.sensitiveTools)].filter((entry) => {
      if ((INTERNAL_TOOLS as readonly string[]).includes(entry)) return (bot.internalTools as string[]).includes(entry);
      const at = entry.indexOf(TOOL_SEPARATOR);
      return mcpServers.includes(at < 0 ? entry : entry.slice(0, at));
    });

    try {
      const created = await deps.create({
        name: bot.name,
        instructions: bot.instructions,
        model: modelHere ? bot.model : AUTO_MODEL,
        mcpServers,
        internalTools: [...new Set(bot.internalTools)],
        sensitiveTools,
        allowedEngines: [...new Set(bot.allowedEngines)].filter((engine) => Object.hasOwn(engines, engine)),
        ...(isAvatar(bot.avatar) ? { avatar: bot.avatar } : {}),
      });
      result.created.push(created);
      ids.set(bot.id, created.id);
      if (missingConnectors.length > 0 || !modelHere) result.changed.push({ name: bot.name, missingConnectors, modelReplaced: modelHere ? null : bot.model });
    } catch (error) {
      if (error instanceof BotLimitError) {
        full = true;
        result.notCreated.push(bot.name);
      } else if (error instanceof InvalidBotError) {
        result.refused.push({ name: bot.name, field: error.field });
      } else {
        throw error;
      }
    }
  }

  // Only now is every id known. Bots that were already here keep their instructions.
  for (const [index, created] of result.created.entries()) {
    const instructions = created.instructions.replace(/`([a-z0-9][a-z0-9-]{0,39})`/g, (all, id: string) => (ids.has(id) && ids.get(id) !== id ? `\`${ids.get(id)!}\`` : all));
    if (instructions === created.instructions || instructions.length > MAX_INSTRUCTIONS_CHARS) continue;
    result.created[index] = await deps.update(created.id, { ...inputOf(created), instructions });
  }
  return result;
}
