// Types for mcp-confirm.mjs, which stays plain JavaScript because Electron loads it as it is.
export type PlainMcpInput = { name: string; description: string; command: string; args: string[]; env: Record<string, string> };
export function visible(text: string): string;
export function normalizeMcpInput(raw: unknown): PlainMcpInput | null;
export function mcpConfirmBox(input: PlainMcpInput, lang: 'pt' | 'en'): { message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number; confirmId: number };
