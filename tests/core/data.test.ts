// What is on disk: how much, and which conversations no longer have a bot.
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { removeOrphans, summarizeData } from '../../src/core/data.ts';
import { makeEvent } from '../../src/core/events.ts';
import { ThreadStore } from '../../src/core/store.ts';

let home: string;
let store: ThreadStore;
const say = (threadId: string, text: string) => store.append(makeEvent('user.message', { threadId, turnId: null, botId: null }, { text }));
const files = async () => (await readdir(join(home, 'threads'))).sort();

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'trama-data-'));
  store = new ThreadStore(home);
});
afterEach(() => rm(home, { recursive: true, force: true }));

describe('ThreadStore: sizes and removal', () => {
  test('sizes lists every conversation with its bytes; none when the folder does not exist', async () => {
    expect(await store.sizes()).toEqual([]);
    await say('dm-a', 'hi');
    await say('g-team', 'hello there');
    const sizes = await store.sizes();
    expect(sizes.map((item) => item.id)).toEqual(['dm-a', 'g-team']);
    expect(sizes.every((item) => item.bytes > 0)).toBe(true);
    expect(sizes[1]!.bytes).toBeGreaterThan(sizes[0]!.bytes);
  });

  test('a file that is not a conversation is not counted', async () => {
    await say('dm-a', 'hi');
    await writeFile(join(home, 'threads', 'notes.txt'), 'x');
    await writeFile(join(home, 'threads', 'Bad Name.ndjson'), 'x');
    expect((await store.sizes()).map((item) => item.id)).toEqual(['dm-a']);
  });

  test('remove deletes one conversation and says whether it was there', async () => {
    await say('dm-a', 'hi');
    await say('dm-b', 'hi');
    expect(await store.remove('dm-a')).toBe(true);
    expect(await store.remove('dm-a')).toBe(false);
    expect(await files()).toEqual(['dm-b.ndjson']);
    expect(await store.read('dm-a')).toEqual([]);
  });

  test('remove takes only a valid id: nothing outside the folder can be named', async () => {
    await expect(store.remove('../bots')).rejects.toThrow(/invalid thread id/);
  });

  test('a conversation written again after being removed starts clean', async () => {
    await say('dm-a', 'old');
    await store.remove('dm-a');
    await say('dm-a', 'new');
    expect((await store.read('dm-a')).map((e) => (e.type === 'user.message' ? e.data.text : ''))).toEqual(['new']);
  });
});

describe('summarizeData', () => {
  test('counts conversations and names the ones whose bot or group is gone', async () => {
    await say('dm-tars', 'hi');
    await say('dm-gone', 'hello');
    await say('g-old', 'hello');
    const summary = await summarizeData({ home, store, live: () => ['dm-tars', 'g-team'] });
    expect(summary.home).toBe(home);
    expect(summary.threads.count).toBe(3);
    expect(summary.orphans.count).toBe(2);
    expect(summary.orphans.ids).toEqual(['dm-gone', 'g-old']);
    expect(summary.threads.bytes).toBeGreaterThan(summary.orphans.bytes);
    expect(summary.orphans.bytes).toBeGreaterThan(0);
  });

  test('an empty data folder is all zeros', async () => {
    expect(await summarizeData({ home, store, live: () => [] })).toEqual({ home, threads: { count: 0, bytes: 0 }, orphans: { count: 0, bytes: 0, ids: [] } });
  });
});

describe('removeOrphans', () => {
  test('deletes the conversations with no bot and leaves every other file alone', async () => {
    await say('dm-tars', 'hi');
    await say('dm-gone', 'hello');
    await say('g-old', 'hello');
    await mkdir(join(home, 'threads'), { recursive: true });
    await writeFile(join(home, 'threads', 'notes.txt'), 'x');
    const result = await removeOrphans({ store, live: () => ['dm-tars'] });
    expect(result.removed).toEqual(['dm-gone', 'g-old']);
    expect(result.bytes).toBeGreaterThan(0);
    expect(await files()).toEqual(['dm-tars.ndjson', 'notes.txt']);
  });

  test('a conversation that got a bot between the listing and the delete is kept', async () => {
    await say('dm-a', 'hi');
    await say('dm-b', 'hi');
    let calls = 0;
    // The first look says both are orphans; by the time dm-b is reached, a bot owns it.
    const live = () => ((calls += 1) <= 2 ? [] : ['dm-b']);
    const result = await removeOrphans({ store, live });
    expect(result.removed).toEqual(['dm-a']);
    expect(await files()).toEqual(['dm-b.ndjson']);
  });

  test('nothing to delete is not an error', async () => {
    expect(await removeOrphans({ store, live: () => [] })).toEqual({ removed: [], bytes: 0 });
  });
});
