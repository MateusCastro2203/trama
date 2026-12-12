// What is on disk: how much of it there is, and which conversations are left
// from a bot or a group that no longer exists.

import type { ThreadStore } from './store.ts';

export type DataSummary = {
  /** The data folder. */
  home: string;
  threads: { count: number; bytes: number };
  /** Conversations no bot or group owns anymore. They stay on disk until the person deletes them. */
  orphans: { count: number; bytes: number; ids: string[] };
};

type Sizes = Pick<ThreadStore, 'sizes'>;
/** The ids of the conversations that have an owner now: `dm-<bot>` of each bot and each group. */
type Live = () => string[];

export async function summarizeData(deps: { home: string; store: Sizes; live: Live }): Promise<DataSummary> {
  const sizes = await deps.store.sizes();
  const live = new Set(deps.live());
  const orphans = sizes.filter((item) => !live.has(item.id));
  const total = (items: { bytes: number }[]) => items.reduce((sum, item) => sum + item.bytes, 0);
  return {
    home: deps.home,
    threads: { count: sizes.length, bytes: total(sizes) },
    orphans: { count: orphans.length, bytes: total(orphans), ids: orphans.map((item) => item.id) },
  };
}

/**
 * Deletes every conversation with no owner. Ownership is asked again right
 * before each file goes: a bot created meanwhile keeps its conversation.
 */
export async function removeOrphans(deps: { store: Sizes & Pick<ThreadStore, 'remove'>; live: Live }): Promise<{ removed: string[]; bytes: number }> {
  const sizes = await deps.store.sizes();
  const liveAtStart = new Set(deps.live());
  const removed: string[] = [];
  let bytes = 0;
  for (const item of sizes) {
    if (liveAtStart.has(item.id) || deps.live().includes(item.id)) continue;
    if (!(await deps.store.remove(item.id))) continue;
    removed.push(item.id);
    bytes += item.bytes;
  }
  return { removed, bytes };
}
