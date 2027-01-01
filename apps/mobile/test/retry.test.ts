// Unit coverage for lib/retry.ts, which no other test file covers: backoff pacing, abort
// mid-wait, shouldRetry refusals and the observer callback. `load` never awaits, so the fake
// functions return promises instead of being `async`.
import { describe, expect, it, vi } from 'vitest';

import { RETRY_DELAYS_MS, retryUntilLoaded } from '../src/lib/retry';

/** A wait that records the requested delays and resolves immediately (or rejects on abort). */
function fakeWait(delays: number[], reason?: Error) {
  return (milliseconds: number, signal?: AbortSignal): Promise<undefined> => {
    delays.push(milliseconds);
    if (signal?.aborted === true) return Promise.reject(reason ?? new Error('aborted'));
    return Promise.resolve(undefined);
  };
}

describe('retryUntilLoaded', () => {
  it('returns the first success without waiting', async () => {
    const delays: number[] = [];
    expect(await retryUntilLoaded(() => Promise.resolve('done'), { wait: fakeWait(delays) })).toBe(
      'done',
    );
    expect(delays).toEqual([]);
  });

  it('tries again through the default delay ladder, then the last repeats', async () => {
    const delays: number[] = [];
    let attempts = 0;
    const load = () => {
      attempts += 1;
      return attempts < 9 ? Promise.reject(new Error('flaky')) : Promise.resolve('up');
    };
    expect(await retryUntilLoaded(load, { wait: fakeWait(delays) })).toBe('up');
    expect(delays).toEqual(RETRY_DELAYS_MS.slice(0, 7).concat([60_000, 60_000]));
    expect(attempts).toBe(9);
  });

  it('tells onFailure about each failed attempt that will be tried again', async () => {
    const failures: unknown[] = [];
    let attempts = 0;
    const load = () => {
      attempts += 1;
      return attempts === 1 ? Promise.reject(new Error('first')) : Promise.resolve('ok');
    };
    await retryUntilLoaded(load, {
      onFailure: (error) => failures.push(error),
      wait: fakeWait([]),
    });
    expect(attempts).toBe(2);
    expect(failures).toEqual([new Error('first')]);
  });

  it('a refused error is thrown instead of retried', async () => {
    const refused = new Error('400 bad request');
    await expect(
      retryUntilLoaded(() => Promise.reject(refused), {
        shouldRetry: (error) => error !== refused,
        wait: fakeWait([]),
      }),
    ).rejects.toBe(refused);
  });

  it('an error thrown with the signal already aborted comes straight out, no wait', async () => {
    const controller = new AbortController();
    const reason = new Error('user left the screen');
    let attempts = 0;
    const load = () => {
      attempts += 1;
      controller.abort();
      return Promise.reject(reason);
    };
    await expect(
      retryUntilLoaded(load, { signal: controller.signal, wait: fakeWait([]) }),
    ).rejects.toBe(reason);
    expect(attempts).toBe(1);
  });

  it('a custom wait sees the signal: aborting mid-wait rejects with the abort reason', async () => {
    const controller = new AbortController();
    const reason = new Error('user left the screen');
    let attempts = 0;
    const load = () => {
      attempts += 1;
      return Promise.reject(new Error('interrupted'));
    };
    const wait = () => {
      controller.abort(reason);
      return Promise.reject(reason);
    };
    await expect(retryUntilLoaded(load, { signal: controller.signal, wait })).rejects.toBe(reason);
    expect(attempts).toBe(1);
  });

  it('a custom ladder is used as given', async () => {
    const delays: number[] = [];
    let attempts = 0;
    const load = () => {
      attempts += 1;
      return attempts < 4 ? Promise.reject(new Error('no')) : Promise.resolve('ok');
    };
    await retryUntilLoaded(load, { retryDelaysMs: [10, 20], wait: fakeWait(delays) });
    expect(delays).toEqual([10, 20, 20]);
  });

  it('the real default wait resolves on its timer, so the next attempt runs after the delay', async () => {
    vi.useFakeTimers();
    const waits: number[] = [];
    let attempts = 0;
    const loading = retryUntilLoaded(
      () => {
        attempts += 1;
        return attempts < 3 ? Promise.reject(new Error('down')) : Promise.resolve('up');
      },
      {
        retryDelaysMs: [50],
        wait: (ms) => {
          waits.push(ms);
          const { promise, resolve } = Promise.withResolvers<undefined>();
          setTimeout(resolve, ms);
          return promise;
        },
      },
    );
    const settled = expect(loading).resolves.toBe('up');
    await vi.advanceTimersByTimeAsync(100);
    await settled;
    expect(waits).toEqual([50, 50]);
    vi.useRealTimers();
  });
});
