// Types for runtime.mjs, which stays plain JavaScript because Electron loads it as it is.
export function coreCommand(options: { packaged: boolean; execPath: string; root: string }): { command: string; args: string[]; env: Record<string, string> };
export function isAppUrl(url: string, options: { dev: boolean; devUrl: string; builtPage: string }): boolean;
export function ENGINE_DIRS(home: string): string[];
export function enginePath(path: string | undefined, home: string): string;
export const MAX_LOG_BYTES: number;
export function appendLog(file: string, chunk: string, maxBytes?: number): void;
