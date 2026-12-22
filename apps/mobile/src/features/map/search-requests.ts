export interface SearchRequest {
  cancel: () => void;
  /** Whether its response, and work it left for a later frame, may still change the screen. */
  isCurrent: () => boolean;
  /** The response (or failure) has been handled. The request stays current until replaced. */
  settle: () => void;
  signal: AbortSignal;
}

export interface SearchRequests {
  /** Starts a request, cancelling the one before it. */
  begin: () => SearchRequest;
  cancel: () => void;
  /** Whether a current request is still waiting for its response. */
  isPending: () => boolean;
}

/** One search at a time: only the newest request that nobody cancelled may answer. */
export function createSearchRequests(): SearchRequests {
  let current: { controller: AbortController; settled: boolean } | undefined;

  const cancel = () => {
    current?.controller.abort();
    current = undefined;
  };

  return {
    begin: () => {
      cancel();
      const entry = { controller: new AbortController(), settled: false };
      current = entry;
      const isCurrent = () => current === entry;
      return {
        cancel: () => {
          if (isCurrent()) cancel();
        },
        isCurrent,
        settle: () => {
          entry.settled = true;
        },
        signal: entry.controller.signal,
      };
    },
    cancel,
    isPending: () => current !== undefined && !current.settled,
  };
}
