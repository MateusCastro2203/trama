// Types for extras.mjs, which is JavaScript because the Electron shell runs it as is.
export function createNotifier(deps: { show: (notice: { title: string; body: string }) => void; isFocused: () => boolean; now?: () => number }): (input: unknown) => boolean;
export type LoginItem = { supported: boolean; enabled: boolean };
export function createLoginItem(deps: {
  app: { isPackaged: boolean; getLoginItemSettings: () => { openAtLogin: boolean }; setLoginItemSettings: (settings: { openAtLogin: boolean }) => void };
  platform?: string;
}): { get(): LoginItem; set(enabled: boolean): LoginItem };
