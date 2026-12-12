// Where the core is and the secret to talk to it.
// In the desktop app the preload script provides both. In a plain browser
// during development they can come from Vite env variables instead.

import type { ApiConfig } from './api.ts';

declare global {
  interface Window {
    trama?: Partial<ApiConfig>;
  }
}

export function readConfig(): ApiConfig | null {
  const fromShell = window.trama;
  if (fromShell?.apiBase && fromShell.token) {
    return { apiBase: fromShell.apiBase, token: fromShell.token };
  }
  const env = import.meta.env as Record<string, string | undefined>;
  if (env.VITE_TRAMA_API && env.VITE_TRAMA_TOKEN) {
    return { apiBase: env.VITE_TRAMA_API, token: env.VITE_TRAMA_TOKEN };
  }
  return null;
}
