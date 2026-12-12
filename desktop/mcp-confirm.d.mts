// Types for mcp-confirm.mjs, which stays plain JavaScript because Electron loads it as it is.
export type PlainMcpInput = { name: string; description: string; command: string; args: string[]; env: Record<string, string> };
export function visible(text: string): string;
export function normalizeMcpInput(raw: unknown): PlainMcpInput | null;
export function mcpConfirmBox(input: PlainMcpInput, lang: 'pt' | 'en'): { message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number; confirmId: number };
export type McpAddResult = { ok: true; server: unknown } | { ok: false; error: string; field?: string };
export function createMcpAdder<Context = undefined>(deps: {
  fetch: typeof fetch;
  ask: (box: ReturnType<typeof mcpConfirmBox>, context: Context) => Promise<number>;
  config: () => { apiBase: string; token: string } | null;
  shellToken: () => string | null;
  now?: () => number;
  log?: (message: string) => void;
}): (raw: unknown, lang: unknown, context?: Context) => Promise<McpAddResult>;
