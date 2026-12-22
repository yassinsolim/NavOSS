import { NavOssApiError } from '../../lib/api';
import { retryUntilLoaded } from '../../lib/retry';

/** A server without the endpoint (404) or the region (400) gives the same answer every time. */
function mayRecover(error: unknown): boolean {
  return !(error instanceof NavOssApiError && (error.status === 400 || error.status === 404));
}

/**
 * Loads one regional overlay dataset, asking again with backoff after an outage or a lost
 * connection: the region can stay the same for a whole drive, so nothing else would ask again.
 * Returns the stop function; nothing is published after it runs.
 */
export function startOverlayLoad<T>(
  load: (signal: AbortSignal) => Promise<T>,
  publish: (value: T) => void,
): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  retryUntilLoaded(() => load(signal), { shouldRetry: mayRecover, signal }).then(
    (value) => {
      if (!signal.aborted) publish(value);
    },
    // Stopped, or a server that does not have this dataset: the layer stays empty.
    () => undefined,
  );
  return () => {
    controller.abort();
  };
}
