import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { ClaudeDriver, isRateLimitMessage } from '../../src/drivers/claude.ts';
import { RateLimitError, type DriverOutput, type TurnInput } from '../../src/drivers/driver.ts';
import { FakeDriver } from '../../src/drivers/fake.ts';

const turn = (change: Partial<TurnInput> = {}): TurnInput => ({
  prompt: 'hi',
  model: 'fast',
  systemPrompt: '',
  mcpEndpoint: null,
  sessionRef: null,
  signal: new AbortController().signal,
  ...change,
});

async function run(outputs: AsyncIterable<DriverOutput>): Promise<{ outputs: DriverOutput[]; error: unknown }> {
  const collected: DriverOutput[] = [];
  try {
    for await (const output of outputs) collected.push(output);
    return { outputs: collected, error: null };
  } catch (error) {
    return { outputs: collected, error };
  }
}

describe('telling a rate limit from another failure by its words', () => {
  test.each([
    "You've hit your usage limit · resets 3pm",
    'Claude usage limit reached. Your limit will reset at 5pm.',
    'API Error: 429 {"type":"error","error":{"type":"rate_limit_error"}}',
    'rate limit exceeded',
    'You have hit your limit',
    'Weekly limit reached',
    'quota exceeded for this account',
  ])('%j is a rate limit', (message) => {
    expect(isRateLimitMessage(message)).toBe(true);
  });

  test.each([
    'claude reported an error',
    'There\'s an issue with the selected model (nope). It may not exist or you may not have access to it.',
    'claude exited with code 1: no error output',
    'the delegation limit is 2 levels',
    'error 4290',
    'Context limit reached · /compact or /clear to continue',
    'Prompt is too long: token limit exceeded',
    'max turns limit reached',
    'claude exited with code 1: Error: connect ECONNREFUSED 127.0.0.1:429',
    'Unknown slash command: quota',
    '',
  ])('%j is not', (message) => {
    expect(isRateLimitMessage(message)).toBe(false);
  });
});

describe('the fake driver out of quota', () => {
  const driver = new FakeDriver({
    delayMs: 0,
    replies: [
      { match: '^hi', model: 'fast', chunks: ['half '], fail: 'rate_limit' },
      { match: '^hi', chunks: ['hello'] },
    ],
  });

  test('fails as a rate limit after the first chunk, on the model the entry names', async () => {
    const { outputs, error } = await run(driver.runTurn(turn()));
    expect(outputs).toEqual([{ type: 'text.delta', data: { text: 'half ' } }]);
    expect(error).toBeInstanceOf(RateLimitError);
  });

  test('another model gets the next entry that matches', async () => {
    const { outputs, error } = await run(driver.runTurn(turn({ model: 'careful' })));
    expect(error).toBeNull();
    expect(outputs[0]).toEqual({ type: 'text.delta', data: { text: 'hello' } });
  });
});

describe('the claude driver out of quota', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'cookies-limit-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const driverFor = (mode: string) =>
    new ClaudeDriver({
      command: process.execPath,
      commandArgs: [join(process.cwd(), 'tests/fixtures/fake-claude.mjs')],
      cwd: join(dir, 'cwd'),
      env: { PATH: process.env.PATH ?? '', FAKE_CLAUDE_MODE: mode },
    });

  test.each(['rate-limit', 'rate-limit-stderr'])('%s: the turn fails as a rate limit', async (mode) => {
    const driver = driverFor(mode);
    const { error } = await run(driver.runTurn(turn({ model: 'haiku' })));
    expect(error).toBeInstanceOf(RateLimitError);
    await driver.stop();
  });

  test('any other failure stays an ordinary error', async () => {
    const driver = driverFor('bad-model');
    const { error } = await run(driver.runTurn(turn({ model: 'haiku' })));
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(RateLimitError);
    await driver.stop();
  });
});
