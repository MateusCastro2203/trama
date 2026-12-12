import type { BotConfig } from '../../../../src/harness/harness.ts';
import type { BotInput } from '../../../../src/registry/registry.ts';

/**
 * The same bot with a connector turned on or off, as the body the API takes.
 * A connector the catalog no longer has is dropped on the way: the core would
 * refuse the whole change because of it. Turning a connector off also drops
 * the "ask me first" marks on its tools.
 */
export function botWithConnector(bot: BotConfig, server: string, on: boolean, catalog: readonly string[]): BotInput {
  const kept = bot.mcpServers.filter((name) => name !== server && catalog.includes(name));
  const mcpServers = on ? [...kept, server] : kept;
  const input: BotInput = {
    name: bot.name,
    instructions: bot.instructions,
    model: bot.model,
    mcpServers,
    internalTools: [...bot.internalTools],
    sensitiveTools: bot.sensitiveTools.filter((tool) => {
      const at = tool.indexOf('__');
      return at < 0 || mcpServers.includes(tool.slice(0, at));
    }),
    allowedEngines: [...bot.allowedEngines],
  };
  if (bot.avatar !== undefined) input.avatar = bot.avatar;
  return input;
}
