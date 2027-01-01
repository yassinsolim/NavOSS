import { describe, expect, it } from 'vitest';

import {
  isCoordinateServed,
  serverAreaForCoordinate,
  serverConfigFromPayload,
} from '../src/index.js';

// Realistic fixtures: bounds from the recorded v2 config (apps/mobile fixtures).
const ALBERTA_BOUNDS = {
  northEast: { latitude: 60.000008, longitude: -110.000015 },
  southWest: { latitude: 48.996747, longitude: -120.002715 },
} as const;
const CALGARY = { latitude: 51.04427, longitude: -114.06309 } as const;
const KELOWNA = { latitude: 49.8879, longitude: -119.496 } as const;

const payloadFor = (coverage: unknown, endpoints?: unknown, features?: unknown): unknown => ({
  apiVersion: 'v2',
  coverage,
  ...(endpoints === undefined ? {} : { endpoints }),
  ...(features === undefined ? {} : { features }),
});

describe('serverConfigFromPayload', () => {
  it('builds the strict coverage and capabilities of a v2 config payload', () => {
    const config = serverConfigFromPayload(
      payloadFor(
        {
          displayName: 'Alberta and British Columbia',
          id: 'alberta-british-columbia',
          serviceAreas: [
            { bounds: ALBERTA_BOUNDS, displayName: 'Alberta', id: 'alberta' },
            { bounds: ALBERTA_BOUNDS, displayName: 'British Columbia', id: 'british-columbia' },
          ],
        },
        { routes: '/v2/routes' },
        { communityReports: true, liveTraffic: false, officialSafetyCameras: true },
      ),
    );
    expect(config.apiVersion).toBe('v2');
    expect(config.coverage.areas.map((area) => area.id)).toEqual(['alberta', 'british-columbia']);
    expect(config.capabilities).toEqual({
      communityReports: true,
      liveTraffic: false,
      officialSafetyCameras: true,
      productionSearch: false,
      routesV2: true,
    });
    // Declaring a registered province pulls in its bundled polygon for eligibility.
    expect(config.coverage.areas[0]?.boundary).toBeDefined();
  });

  it('treats a v1 rectangle as the whole declared area, without a boundary', () => {
    const config = serverConfigFromPayload(
      payloadFor(
        {
          bounds: {
            northEast: { latitude: 60.1, longitude: -110 },
            southWest: { latitude: 49, longitude: -120.1 },
          },
          displayName: 'Alberta',
          id: 'alberta',
        },
        { routes: '/v1/routes' },
      ),
    );
    const [area] = config.coverage.areas;
    expect(area?.boundary).toBeUndefined();
    expect(config.capabilities.routesV2).toBe(false);
    expect(isCoordinateServed(config.coverage, { latitude: 51.05, longitude: -114.06 })).toBe(true);
    expect(isCoordinateServed(config.coverage, { latitude: 49.28, longitude: -123.12 })).toBe(
      false,
    );
  });

  it('drops a malformed area instead of widening it to a rectangle, and refuses an empty coverage', () => {
    const config = serverConfigFromPayload(
      payloadFor({
        displayName: 'Broken',
        id: 'broken',
        serviceAreas: [
          { bounds: ALBERTA_BOUNDS, displayName: 'Alberta', id: 'alberta' },
          {
            boundary: { type: 'MultiPolygon', coordinates: [] },
            bounds: ALBERTA_BOUNDS,
            displayName: 'Broken',
            id: 'not-a-province',
          },
        ],
      }),
    );
    expect(config.coverage.areas.map((area) => area.id)).toEqual(['alberta']);
    expect(() =>
      serverConfigFromPayload(payloadFor({ displayName: 'Empty', id: 'empty' })),
    ).toThrow('The NavOSS service declared no usable coverage.');
  });

  it('ignores unknown fields and a garbage endpoints record, the shipped-app tolerance', () => {
    const config = serverConfigFromPayload(
      payloadFor(
        {
          displayName: 'Alberta',
          futureField: { anything: true },
          id: 'alberta',
          serviceAreas: [{ bounds: ALBERTA_BOUNDS, displayName: 'Alberta', id: 'alberta' }],
        },
        { anUnknownEndpoint: '/v9/whatever' },
      ),
    );
    expect(config.coverage.id).toBe('alberta');
    expect(config.capabilities.routesV2).toBe(true);
  });
});

describe('serverAreaForCoordinate', () => {
  it('picks the declared area a point sits in, by bounds or by boundary', () => {
    const coverage = serverConfigFromPayload(
      payloadFor({
        displayName: 'West',
        id: 'west',
        serviceAreas: [
          { bounds: ALBERTA_BOUNDS, displayName: 'Alberta', id: 'alberta' },
          { bounds: ALBERTA_BOUNDS, displayName: 'British Columbia', id: 'british-columbia' },
        ],
      }),
    ).coverage;
    expect(serverAreaForCoordinate(coverage, CALGARY)?.id).toBe('alberta');
    expect(serverAreaForCoordinate(coverage, KELOWNA)?.id).toBe('british-columbia');
    expect(
      serverAreaForCoordinate(coverage, { latitude: 43.65, longitude: -79.38 }),
    ).toBeUndefined();
    expect(serverAreaForCoordinate(coverage, undefined)).toBeUndefined();
  });

  it('keeps the bounds of a v1 rectangle as the whole declared area', () => {
    const coverage = serverConfigFromPayload(
      payloadFor({ bounds: ALBERTA_BOUNDS, displayName: 'Alberta', id: 'alberta' }),
    ).coverage;
    expect(coverage.areas[0]?.boundary).toBeUndefined();
    expect(serverAreaForCoordinate(coverage, CALGARY)?.id).toBe('alberta');
  });
});

describe('isCoordinateServed', () => {
  it('blocks a point outside every declared area, and allows an unknown coverage', () => {
    const coverage = serverConfigFromPayload(
      payloadFor({
        displayName: 'Alberta',
        id: 'alberta',
        serviceAreas: [{ bounds: ALBERTA_BOUNDS, displayName: 'Alberta', id: 'alberta' }],
      }),
    ).coverage;
    expect(isCoordinateServed(coverage, { latitude: 40.7, longitude: -74 })).toBe(false);
    expect(isCoordinateServed(undefined, { latitude: 40.7, longitude: -74 })).toBe(true);
  });
});
