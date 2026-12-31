export const RETRY_DELAYS_MS = [2_000, 4_000, 8_000, 16_000, 30_000, 60_000] as const;

export interface RetryOptions {
  /** Pauses between attempts; the last repeats. */
  retryDelaysMs?: readonly number[];
  /** Told about each failed attempt that will be tried again. */
  onFailure?: (error: unknown) => void;
  /** False for a failure that asking again cannot change; it is thrown. Default: always retry. */
  shouldRetry?: (error: unknown) => boolean;
  signal?: AbortSignal;
  wait?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
}

function waitFor(milliseconds: number, signal?: AbortSignal): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<undefined>();
  const abort = () => {
    clearTimeout(timer);
    reject(signal?.reason);
  };
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', abort);
    resolve(undefined);
  }, milliseconds);
  signal?.addEventListener('abort', abort, { once: true });
  return promise;
}

/** Runs `load` with backoff until it succeeds, `shouldRetry` refuses, or `signal` aborts. */
export async function retryUntilLoaded<T>(
  load: () => Promise<T>,
  {
    onFailure,
    retryDelaysMs = RETRY_DELAYS_MS,
    shouldRetry,
    signal,
    wait = waitFor,
  }: RetryOptions = {},
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await load();
    } catch (error: unknown) {
      if (signal?.aborted === true || shouldRetry?.(error) === false) throw error;
      onFailure?.(error);
      const delay = retryDelaysMs[Math.min(attempt, retryDelaysMs.length - 1)] ?? 60_000;
      await wait(delay, signal);
    }
  }
}
