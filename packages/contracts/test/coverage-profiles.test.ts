import { describe, expect, it } from 'vitest';

import { provinceRegistry } from '../src/index.js';
import {
  MEXICO_PROFILES,
  ROAD_CONNECTIONS,
  UNITED_STATES_PROFILES,
} from '../src/coverage-profiles.js';

describe('ROAD_CONNECTIONS', () => {
  const registeredIds = new Set(provinceRegistry().map(({ area }) => area.id));
  const declaredIds = new Set(provinceRegistry().flatMap(({ connectsTo }) => connectsTo));

  it('names only registered areas, both as keys and as neighbours', () => {
    for (const [id, neighbours] of Object.entries(ROAD_CONNECTIONS)) {
      expect(registeredIds.has(id), id).toBe(true);
      for (const neighbour of neighbours) {
        // coverage.ts turns every entry around, so the registry's lists must stay symmetric
        // after that: the neighbour is a real registration, or an overlay area the registry
        // declares on its own.
        expect(
          registeredIds.has(neighbour) || declaredIds.has(neighbour),
          `${id} -> ${neighbour}`,
        ).toBe(true);
      }
    }
  });

  it('never names an area twice or itself', () => {
    for (const [id, neighbours] of Object.entries(ROAD_CONNECTIONS)) {
      expect(new Set(neighbours).size, id).toBe(neighbours.length);
      expect(neighbours.includes(id), id).toBe(false);
    }
  });
});

describe('the US and Mexican profiles', () => {
  it('covers every US state and Mexican state that is registered, and no other key', () => {
    const usIds = provinceRegistry()
      .filter(({ area: a }) => a.countryCode === 'US')
      .map(({ area: a }) => a.id);
    const mxIds = provinceRegistry()
      .filter(({ area: a }) => a.countryCode === 'MX')
      .map(({ area: a }) => a.id);
    expect(Object.keys(UNITED_STATES_PROFILES).sort()).toEqual([...usIds].sort());
    expect(Object.keys(MEXICO_PROFILES).sort()).toEqual([...mxIds].sort());
  });

  it('gives each state one probe coordinate and at least one time zone', () => {
    for (const profiles of [UNITED_STATES_PROFILES, MEXICO_PROFILES]) {
      for (const [id, profile] of Object.entries(profiles)) {
        const probe = profile.readinessProbe;
        expect(Number.isFinite(probe.latitude), id).toBe(true);
        expect(Number.isFinite(probe.longitude), id).toBe(true);
        expect(profile.timeZones.length, id).toBeGreaterThan(0);
        for (const { timeZone } of profile.timeZones) {
          expect(
            () => new Intl.DateTimeFormat('en', { timeZone }),
            `${id}: ${timeZone}`,
          ).not.toThrow();
        }
      }
    }
  });

  it('keeps raw time zones where one zone rules, and confines the split states to their boxes', () => {
    for (const profiles of [UNITED_STATES_PROFILES, MEXICO_PROFILES]) {
      for (const [id, profile] of Object.entries(profiles)) {
        const confined = profile.timeZones.filter((zone) => zone.within !== undefined);
        if (confined.length === 0) {
          // One zone covers the whole province: no box would carry information.
          expect(profile.timeZones, id).toHaveLength(1);
        }
        // Every confined zone lists what it bounds; a confined-only province is fine too.
        expect(profile.timeZones.length, id).toBeGreaterThanOrEqual(confined.length);
        for (const { within } of confined) {
          if (within === undefined) continue;
          expect(Number.isFinite(within.northEast.latitude), id).toBe(true);
          expect(Number.isFinite(within.southWest.longitude), id).toBe(true);
        }
      }
    }
  });
});
