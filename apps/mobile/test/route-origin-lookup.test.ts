import { describe, expect, it } from 'vitest';

import type { LocationState } from '../src/features/map/idle-camera-follow.js';
import { EMPTY_LOOKUP_LEDGER, lookupOutcome } from '../src/features/map/location-lookup.js';
import {
  lookUpRouteOrigin,
  type MissingFix,
  type RouteOriginLookup,
} from '../src/features/map/route-origin-lookup.js';
import type { RouteOriginSample } from '../src/features/navigation/route-origin.js';

const CALGARY = { latitude: 51.0447, longitude: -114.0719 };

const sample = (overrides: Partial<RouteOriginSample> = {}): RouteOriginSample => ({
  accuracyMeters: 8,
  capturedAtMs: Date.now(),
  coordinate: CALGARY,
  ...overrides,
});

/** A phone and map around one lookup, with the real rules for what a settled lookup may change. */
function harness({
  android = false,
  cached,
  findFix = () => Promise.resolve(sample()),
  granted = true,
}: {
  android?: boolean;
  cached?: RouteOriginSample;
  findFix?: () => Promise<RouteOriginSample | MissingFix>;
  granted?: boolean;
} = {}) {
  let ledger = EMPTY_LOOKUP_LEDGER;
  let state: LocationState = 'idle';
  let shown = cached;
  const begin = () => {
    ledger = { ...ledger, latestLookup: ledger.latestLookup + 1 };
    return ledger;
  };
  const lookup: RouteOriginLookup<RouteOriginSample> = {
    applySample: (applied) => {
      shown = applied;
    },
    begin,
    cachedSample: () => shown,
    ensurePermission: () => Promise.resolve(granted),
    findFix,
    isNewest: (started) => started.latestLookup === ledger.latestLookup,
    outcomeOf: (started, found) => lookupOutcome({ android, found, now: ledger, started }),
    recordFix: () => {
      ledger = { ...ledger, fixesApplied: ledger.fixesApplied + 1 };
    },
    sampleFrom: (fix) => fix,
    setPermission: () => undefined,
    setState: (next) => {
      state = next;
    },
  };
  return {
    lookup,
    shown: () => shown,
    startNewerLookup: () => {
      begin();
      state = 'locating';
    },
    state: () => state,
  };
}

/** A fix that arrives only when the test says so. */
function held() {
  const { promise, reject, resolve } = Promise.withResolvers<RouteOriginSample | MissingFix>();
  return { findFix: () => promise, reject, resolve };
}

const live = () => new AbortController().signal;

describe('route origin lookup', () => {
  it('answers with a fresh cached fix without looking', async () => {
    const cached = sample();
    const h = harness({ cached, findFix: () => Promise.reject(new Error('looked')) });
    expect(await lookUpRouteOrigin(live(), h.lookup)).toBe(cached);
    expect(h.state()).toBe('idle');
  });

  it('shows and answers with a new fix', async () => {
    const h = harness();
    const found = await lookUpRouteOrigin(live(), h.lookup);
    expect(found).toMatchObject({ coordinate: CALGARY });
    expect(h.shown()).toBe(found);
    expect(h.state()).toBe('visible');
  });

  it('reports a refused permission', async () => {
    const h = harness({ granted: false });
    expect(await lookUpRouteOrigin(live(), h.lookup)).toBe('denied');
    expect(h.state()).toBe('denied');
  });

  it.each(['no-fix', 'services-off'] as const)('ends the search on %s', async (missing) => {
    const h = harness({ findFix: () => Promise.resolve(missing) });
    expect(await lookUpRouteOrigin(live(), h.lookup)).toBe(missing);
    expect(h.state()).toBe('error');
  });

  it('ends the search when the lookup throws, and passes the error on', async () => {
    const h = harness({ findFix: () => Promise.reject(new Error('no location module')) });
    await expect(lookUpRouteOrigin(live(), h.lookup)).rejects.toThrow('no location module');
    expect(h.state()).toBe('error');
  });

  it('shows a fix too vague to route from, but does not route from it', async () => {
    const vague = sample({ accuracyMeters: 5_000 });
    const h = harness({ findFix: () => Promise.resolve(vague) });
    expect(await lookUpRouteOrigin(live(), h.lookup)).toBe('stale-fix');
    expect(h.shown()).toBe(vague);
    expect(h.state()).toBe('visible');
  });

  it.each([true, false])(
    'still reports what it found when the route is cancelled meanwhile (Android: %s)',
    async (android) => {
      const gps = held();
      const h = harness({ android, findFix: gps.findFix });
      const route = new AbortController();
      const answer = lookUpRouteOrigin(route.signal, h.lookup);
      expect(h.state()).toBe('locating');
      route.abort();
      gps.resolve(sample());
      expect(await answer).toBeUndefined();
      expect(h.state()).toBe('visible');
      expect(h.shown()).toMatchObject({ coordinate: CALGARY });
    },
  );

  it('does not stay locating when a cancelled lookup finds nothing', async () => {
    const gps = held();
    const h = harness({ findFix: gps.findFix });
    const route = new AbortController();
    const answer = lookUpRouteOrigin(route.signal, h.lookup);
    route.abort();
    gps.resolve('no-fix');
    expect(await answer).toBeUndefined();
    expect(h.state()).toBe('error');
  });

  it.each([true, false])(
    'leaves the map to a newer lookup after a cancellation (Android: %s)',
    async (android) => {
      const gps = held();
      const h = harness({ android, findFix: gps.findFix });
      const route = new AbortController();
      const answer = lookUpRouteOrigin(route.signal, h.lookup);
      route.abort();
      h.startNewerLookup();
      gps.resolve('no-fix');
      expect(await answer).toBeUndefined();
      expect(h.state()).toBe('locating');
    },
  );

  it('does not start for a route that is already cancelled', async () => {
    const h = harness();
    expect(await lookUpRouteOrigin(AbortSignal.abort(), h.lookup)).toBeUndefined();
    expect(h.state()).toBe('idle');
  });
});
