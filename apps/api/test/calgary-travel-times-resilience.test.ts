import { CALGARY_TRAVEL_TIMES_SOURCE_ID } from '@navoss/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CorridorTable } from '../src/calgary-travel-times/corridors.js';
import type { TravelTimesFeed } from '../src/calgary-travel-times/feed.js';
import type { CorridorPlacer, PlacementOutcome } from '../src/calgary-travel-times/placement.js';
import {
  createCalgaryTravelTimesService,
  type CityEnrichableRoute,
} from '../src/calgary-travel-times/service.js';
import { haversineMeters, type Position } from '../src/traffic/geo.js';
import type { MatchedEdge } from '../src/traffic/map-matcher.js';

const NOW = Date.parse('2026-11-27T16:00:00Z');
const DECLARED = { alternatives: 1, trafficSources: [CALGARY_TRAVEL_TIMES_SOURCE_ID] };

/** 5 km due south in 100 m segments; `offset` moves the road east and changes its edge ids. */
function line(offset: number): Position[] {
  return Array.from({ length: 51 }, (_, index) => [-114.0 + offset, 51.05 - index * 0.0009]);
}
function walk(geometry: readonly Position[], firstEdge: number): MatchedEdge[] {
  return geometry.slice(1).map((to, index) => {
    const from = geometry[index] ?? to;
    return {
      beginShapeIndex: index,
      endShapeIndex: index + 1,
      forward: true,
      fromFraction: 0,
      graphId: firstEdge + index,
      lengthMeters: haversineMeters(from, to),
      line: [from, to],
      roadClass: 'motorway',
      speedKph: 100,
      toFraction: 1,
      use: 'road',
      wayId: 1,
    };
  });
}
function route(id: string, geometry: Position[], durationSeconds: number): CityEnrichableRoute {
  const distanceMeters = walk(geometry, 0).reduce((sum, edge) => sum + edge.lengthMeters, 0);
  return {
    distanceMeters,
    durationSeconds,
    geometry,
    id,
    label: 'fastest',
    steps: [
      {
        distanceMeters,
        durationSeconds,
        geometry,
        instruction: 'Drive south.',
        maneuver: { location: geometry[0] ?? [0, 0], type: 'depart' },
      },
    ],
  } as unknown as CityEnrichableRoute;
}

const JAMMED = line(0);
const AROUND = line(0.02);
const JAM = 'SB Test Tr';
const OTHER = 'NB Test Tr';

const table: CorridorTable = {
  baselines: { method: 'test', recordedFrom: null, recordedTo: null, snapshots: 0 },
  corridors: [JAM, OTHER].map((segment) => ({
    anchors: [
      { headingDegrees: 180, latitude: 51.05, longitude: -114 },
      { headingDegrees: 180, latitude: 51.005, longitude: -114 },
    ],
    baselineMinutes: 4,
    expectedMeters: 5_000,
    roads: ['Test Trail'],
    segment,
  })),
  format: 'navoss-calgary-travel-times-corridors',
  formatVersion: 1,
  leftOut: [],
};
const feed: TravelTimesFeed = {
  counters: () => ({
    fetchFailures: 0,
    fetches: 1,
    malformedRows: 0,
    notModified: 0,
    rejectedAnswers: 0,
  }),
  refresh: () => Promise.resolve(),
  snapshot: () => ({
    fetchedAtMs: NOW,
    rows: new Map([[JAM, { lastUpdateMs: NOW - 60_000, minutes: 12 }]]),
  }),
  start: () => undefined,
  stop: () => undefined,
};
const placedJam: PlacementOutcome = {
  corridor: {
    lengthMeters: 5_000,
    pieces: walk(JAMMED, 1_000).map((edge) => ({
      edgeMeters: edge.lengthMeters,
      fromFraction: 0,
      graphId: edge.graphId ?? 0,
      toFraction: 1,
    })),
    segment: JAM,
  },
  lengthMeters: 5_000,
  roadShare: 1,
  status: 'placed',
};
const unavailable: PlacementOutcome = {
  reason: 'unavailable',
  status: 'failed',
};

afterEach(() => {
  vi.useRealTimers();
});

describe('City travel times when Valhalla cannot answer', () => {
  it('never offers a way around a jam whose own traffic could not be checked', async () => {
    const place = vi.fn<CorridorPlacer['place']>((definition) =>
      Promise.resolve(definition.segment === JAM ? placedJam : unavailable),
    );
    let refuseWalk = true;
    const service = createCalgaryTravelTimesService({
      clock: () => NOW,
      feed,
      mapMatcher: {
        walkRoute: (geometry) => {
          if (geometry[0]?.[0] === JAMMED[0]?.[0]) return Promise.resolve(walk(geometry, 1_000));
          return Promise.resolve(refuseWalk ? undefined : walk(geometry, 9_000));
        },
      },
      mode: 'live',
      placer: { place },
      table,
    });
    service.start();
    await vi.waitFor(() => {
      expect(service.metrics().corridorsPlaced).toBe(1);
    });
    const avoid = () => Promise.resolve([route('around', AROUND, 300)]);

    const unchecked = await service.enrich([route('jammed', JAMMED, 240)], DECLARED, avoid);
    expect(unchecked?.routes.map(({ id, label }) => [id, label])).toEqual([['jammed', 'fastest']]);
    expect(unchecked?.routes[0]?.traffic?.delaySeconds).toBeGreaterThan(180);
    expect(service.metrics()).toMatchObject({ avoidIncluded: 0, avoidRequests: 1 });

    // The same route is offered, and leads, once Valhalla confirms the roads it uses.
    refuseWalk = false;
    const checked = await service.enrich([route('jammed', JAMMED, 240)], DECLARED, avoid);
    expect(checked?.routes.map(({ id }) => id)).toEqual(['around', 'jammed']);
    expect(service.metrics().avoidIncluded).toBe(1);
    service.close();
  });

  it('keeps the corridors already placed when a retry on the same graph fails', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let down = false;
    const place = vi.fn<CorridorPlacer['place']>((definition) =>
      Promise.resolve(!down && definition.segment === JAM ? placedJam : unavailable),
    );
    const service = createCalgaryTravelTimesService({
      clock: () => NOW,
      feed,
      graphVersion: () => Promise.resolve('graph-1'),
      mapMatcher: { walkRoute: (geometry) => Promise.resolve(walk(geometry, 1_000)) },
      mode: 'live',
      placer: { place },
      table,
    });
    service.start();
    await vi.waitFor(() => {
      expect(service.metrics().corridorsPlaced).toBe(1);
    });

    down = true;
    place.mockClear();
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => {
      expect(place).toHaveBeenCalled();
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(place.mock.calls.map(([definition]) => definition.segment)).toEqual([OTHER]);
    expect(service.metrics().corridorsPlaced).toBe(1);
    const routes = await service.enrich([route('jammed', JAMMED, 240)], DECLARED);
    expect(routes?.routes[0]?.traffic?.delaySeconds).toBeGreaterThan(180);
    service.close();
  });
});
