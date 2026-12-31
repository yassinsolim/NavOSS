import {
  newestValidRouteOriginSample,
  type RouteOriginFailure,
  routeRequestOriginFromSample,
  type RouteOriginSample,
} from '../navigation/route-origin';
import type { LocationState } from './idle-camera-follow';
import type { LookupLedger, LookupOutcome } from './location-lookup';

/** Why the device gave no fix at all. */
export type MissingFix = Extract<RouteOriginFailure, 'no-fix' | 'services-off'>;

/** The device and map around a route-origin lookup. */
export interface RouteOriginLookup<Fix extends object> {
  applySample: (sample: RouteOriginSample) => void;
  begin: () => LookupLedger;
  cachedSample: () => RouteOriginSample | undefined;
  ensurePermission: () => Promise<boolean>;
  findFix: () => Promise<Fix | MissingFix>;
  /** Whether no other lookup has started since. */
  isNewest: (started: LookupLedger) => boolean;
  outcomeOf: (started: LookupLedger, found: boolean) => LookupOutcome;
  recordFix: (fix: Fix) => void;
  sampleFrom: (fix: Fix) => RouteOriginSample;
  setPermission: (granted: boolean) => void;
  setState: (state: LocationState) => void;
}

/**
 * Finds a fresh, accurate origin for a route: the cached fix when it qualifies, else a new one.
 * Answers undefined once aborted.
 *
 * However it ends, the map does not stay on `'locating'`: a lookup whose route was cancelled still
 * reports what it found, unless a newer lookup has started and will report instead.
 */
export async function lookUpRouteOrigin<Fix extends object>(
  signal: AbortSignal,
  lookup: RouteOriginLookup<Fix>,
): Promise<RouteOriginSample | MissingFix | 'denied' | 'stale-fix' | undefined> {
  // Read through a function: the signal flips while these lookups are awaiting.
  const aborted = () => signal.aborted;
  if (aborted()) return undefined;
  const cached = lookup.cachedSample();
  if (routeRequestOriginFromSample(cached) !== undefined) return cached;

  lookup.setState('locating');
  const started = lookup.begin();
  const settle = (found: boolean): boolean => {
    if (aborted() && !lookup.isNewest(started)) return false;
    const { applyFix, state } = lookup.outcomeOf(started, found);
    if (state !== undefined) lookup.setState(state);
    return applyFix;
  };

  let fix: Fix | MissingFix;
  try {
    const granted = await lookup.ensurePermission();
    lookup.setPermission(granted);
    if (!granted) {
      lookup.setState('denied');
      return aborted() ? undefined : 'denied';
    }
    fix = await lookup.findFix();
  } catch (error) {
    settle(false);
    throw error;
  }

  if (typeof fix === 'string') {
    settle(false);
    return aborted() ? undefined : fix;
  }

  const sample = lookup.sampleFrom(fix);
  const selected = newestValidRouteOriginSample(sample, lookup.cachedSample());
  if (settle(true)) {
    lookup.recordFix(fix);
    // A fix too old or vague to route from still shows where the driver is, as Center does.
    lookup.applySample(selected ?? sample);
  }
  return aborted() ? undefined : (selected ?? 'stale-fix');
}
