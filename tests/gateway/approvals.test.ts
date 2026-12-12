import { afterEach, describe, expect, test, vi } from 'vitest';
import { Approvals } from '../../src/gateway/approvals.ts';

const key = (toolId: string, threadId = 'dm-a') => ({ threadId, toolId });
const never = new AbortController().signal;

afterEach(() => {
  vi.useRealTimers();
});

describe('Approvals', () => {
  test('approve and deny settle the wait', async () => {
    const approvals = new Approvals();
    const first = approvals.wait(key('u1'), never);
    const second = approvals.wait(key('u2'), never);
    expect(approvals.pending('dm-a').sort()).toEqual(['u1', 'u2']);
    expect(approvals.decide('dm-a', 'u1', 'approve')).toBe('ok');
    expect(approvals.decide('dm-a', 'u2', 'deny')).toBe('ok');
    expect(await first).toBe('approved');
    expect(await second).toBe('denied');
    expect(approvals.pending('dm-a')).toEqual([]);
  });

  test('only the first decision counts', async () => {
    const approvals = new Approvals();
    const wait = approvals.wait(key('u1'), never);
    expect(approvals.decide('dm-a', 'u1', 'deny')).toBe('ok');
    expect(approvals.decide('dm-a', 'u1', 'approve')).toBe('unknown');
    expect(await wait).toBe('denied');
  });

  test('a decision for another thread or an invented call changes nothing', async () => {
    const approvals = new Approvals();
    const wait = approvals.wait(key('u1'), never);
    expect(approvals.decide('dm-b', 'u1', 'approve')).toBe('unknown');
    expect(approvals.decide('dm-a', 'nope', 'approve')).toBe('unknown');
    expect(approvals.decide('dm-a', '__proto__', 'approve')).toBe('unknown');
    expect(approvals.pending('dm-a')).toEqual(['u1']);
    expect(approvals.pending('dm-b')).toEqual([]);
    approvals.decide('dm-a', 'u1', 'approve');
    expect(await wait).toBe('approved');
  });

  test('anything but approve or deny is not a decision', () => {
    const approvals = new Approvals();
    void approvals.wait(key('u1'), never);
    expect(approvals.decide('dm-a', 'u1', 'yes' as 'approve')).toBe('unknown');
    expect(approvals.pending('dm-a')).toEqual(['u1']);
  });

  test('the wait can be a limit read when the call starts waiting', async () => {
    vi.useFakeTimers();
    let limit = 1_000;
    const approvals = new Approvals({ timeoutMs: () => limit });
    limit = 3_000;
    const wait = approvals.wait(key('u9'), never);
    await vi.advanceTimersByTimeAsync(2_999);
    expect(approvals.pending('dm-a')).toEqual(['u9']);
    await vi.advanceTimersByTimeAsync(1);
    expect(await wait).toBe('timeout');
  });

  test('nobody answering in time is a timeout, and a late decision is unknown', async () => {
    vi.useFakeTimers();
    const approvals = new Approvals({ timeoutMs: 1_000 });
    const wait = approvals.wait(key('u1'), never);
    await vi.advanceTimersByTimeAsync(999);
    expect(approvals.pending('dm-a')).toEqual(['u1']);
    await vi.advanceTimersByTimeAsync(1);
    expect(await wait).toBe('timeout');
    expect(approvals.decide('dm-a', 'u1', 'approve')).toBe('unknown');
  });

  test('the default wait is five minutes', async () => {
    vi.useFakeTimers();
    const approvals = new Approvals();
    const wait = approvals.wait(key('u1'), never);
    await vi.advanceTimersByTimeAsync(299_999);
    expect(approvals.pending('dm-a')).toEqual(['u1']);
    await vi.advanceTimersByTimeAsync(1);
    expect(await wait).toBe('timeout');
  });

  test('a turn that is cancelled ends the wait at once', async () => {
    const approvals = new Approvals();
    const controller = new AbortController();
    const wait = approvals.wait(key('u1'), controller.signal);
    controller.abort();
    expect(await wait).toBe('cancelled');
    expect(approvals.pending('dm-a')).toEqual([]);
    expect(approvals.decide('dm-a', 'u1', 'approve')).toBe('unknown');
  });

  test('a turn already cancelled never starts waiting', async () => {
    const approvals = new Approvals();
    const controller = new AbortController();
    controller.abort();
    expect(await approvals.wait(key('u1'), controller.signal)).toBe('cancelled');
    expect(approvals.pending('dm-a')).toEqual([]);
  });

  test('a settled wait leaves no timer behind', async () => {
    vi.useFakeTimers();
    const approvals = new Approvals({ timeoutMs: 1_000 });
    const wait = approvals.wait(key('u1'), never);
    approvals.decide('dm-a', 'u1', 'approve');
    await wait;
    expect(vi.getTimerCount()).toBe(0);
  });

  test('the same call cannot wait twice', async () => {
    const approvals = new Approvals();
    const first = approvals.wait(key('u1'), never);
    await expect(approvals.wait(key('u1'), never)).rejects.toThrow('already waiting');
    approvals.decide('dm-a', 'u1', 'approve');
    expect(await first).toBe('approved');
  });
});
