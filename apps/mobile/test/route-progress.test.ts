import type { RouteAlternativeV2 } from '@navoss/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  buildEtaShareMessage,
  distinctRoadName,
  findNearestStepIndex,
  formatArrivalTime,
  formatDistance,
  formatDuration,
  formatTrafficDelay,
  getRemainingRouteGeometry,
  getRemainingRouteSummary,
  getRemainingStepSummary,
  getUpcomingGuidanceStep,
  routeTrafficLabel,
  getUpcomingManeuvers,
  routeViaLabel,
} from '../src/features/navigation/route-progress.js';

const route: RouteAlternativeV2 = {
  distanceMeters: 2_000,
  durationSeconds: 180,
  geometry: [
    [-114.08, 51.04],
    [-114.01, 51.13],
  ],
  id: 'route-1',
  label: 'fastest',
  steps: [
    {
      distanceMeters: 500,
      durationSeconds: 60,
      geometry: [
        [-114.08, 51.04],
        [-114.07, 51.05],
      ],
      instruction: 'Head north.',
      maneuverType: 'depart',
      roadName: 'Centre Street',
    },
    {
      distanceMeters: 1_500,
      durationSeconds: 120,
      geometry: [
        [-114.03, 51.1],
        [-114.01, 51.13],
      ],
      instruction: 'Continue to the airport.',
      maneuverType: 'turn',
      roadName: 'Airport Trail NE',
    },
  ],
};

describe('route progress', () => {
  it('finds the nearest guidance step', () => {
    expect(
      findNearestStepIndex(route, {
        latitude: 51.101,
        longitude: -114.031,
      }),
    ).toBe(1);
  });

  it('sums the remaining guidance metrics', () => {
    expect(getRemainingRouteSummary(route, 1)).toEqual({
      distanceMeters: 1_500,
      durationSeconds: 120,
    });
  });

  it('reduces the current step continuously from the nearest geometry position', () => {
    const summary = getRemainingRouteSummary(route, 0, {
      latitude: 51.045,
      longitude: -114.075,
    });

    expect(summary.distanceMeters).toBeCloseTo(1_750, 0);
    expect(summary.durationSeconds).toBeCloseTo(150, 0);
  });

  it('reports live distance to the next maneuver', () => {
    const summary = getRemainingStepSummary(route, 0, {
      latitude: 51.045,
      longitude: -114.075,
    });

    expect(summary.distanceMeters).toBeCloseTo(250, 0);
    expect(summary.durationSeconds).toBeCloseTo(30, 0);
  });

  it('pairs the traversed leg countdown with the upcoming maneuver', () => {
    expect(getUpcomingGuidanceStep(route, 0)).toMatchObject({
      instruction: 'Continue to the airport.',
      roadName: 'Airport Trail NE',
    });
    expect(getUpcomingGuidanceStep(route, 1)).toBe(route.steps[1]);
  });

  it('removes completed route geometry while preserving the destination', () => {
    const routeWithSegments: RouteAlternativeV2 = {
      ...route,
      geometry: [
        [-114.08, 51.04],
        [-114.08, 51.08],
        [-114.08, 51.12],
      ],
    };

    expect(getRemainingRouteGeometry(routeWithSegments, 0).length).toBe(3);
    const remainingGeometry = getRemainingRouteGeometry(routeWithSegments, 0.75);
    expect(remainingGeometry).toHaveLength(2);
    expect(remainingGeometry[0][0]).toBeCloseTo(-114.08);
    expect(remainingGeometry[0][1]).toBeCloseTo(51.1);
    expect(remainingGeometry[1]).toEqual([-114.08, 51.12]);
  });

  it('starts the remaining route at the native matched coordinate', () => {
    expect(
      getRemainingRouteGeometry(route, 0.5, {
        latitude: 51.09,
        longitude: -114.045,
      })[0],
    ).toEqual([-114.045, 51.09]);
  });

  it('collapses a completed route at its destination', () => {
    const remainingGeometry = getRemainingRouteGeometry(route, 1);
    expect(remainingGeometry).toEqual([
      [-114.01, 51.13],
      [-114.01, 51.13],
    ]);
  });

  describe('remaining geometry on a long route', () => {
    // 5,000 vertices with repeated points (zero-length segments), as real shapes have.
    const longGeometry: RouteAlternativeV2['geometry'] = Array.from({ length: 5_000 }, (_, i) => {
      const vertex = i - (i % 97 === 0 && i > 0 ? 1 : 0);
      return [-114 + vertex * 0.0004, 51 + Math.sin(vertex / 50) * 0.01];
    });
    const longRoute: RouteAlternativeV2 = { ...route, geometry: longGeometry };

    function haversineMeters(a: [number, number], b: [number, number]): number {
      const radians = (degrees: number) => (degrees * Math.PI) / 180;
      const h =
        Math.sin(radians(b[1] - a[1]) / 2) ** 2 +
        Math.cos(radians(a[1])) * Math.cos(radians(b[1])) * Math.sin(radians(b[0] - a[0]) / 2) ** 2;
      return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
    }

    /** Walks every segment from the start: the definition the fast path must agree with. */
    function walkedRemainder(
      geometry: RouteAlternativeV2['geometry'],
      progress: number,
    ): RouteAlternativeV2['geometry'] {
      const lengths = geometry
        .slice(0, -1)
        .map((start, i) => haversineMeters(start, geometry[i + 1]));
      const completed = progress * lengths.reduce((sum, length) => sum + length, 0);
      let walked = 0;
      for (let i = 0; i < lengths.length; i += 1) {
        if (walked + lengths[i] < completed) {
          walked += lengths[i];
          continue;
        }
        const along = lengths[i] === 0 ? 0 : (completed - walked) / lengths[i];
        const [start, end] = [geometry[i], geometry[i + 1]];
        return [
          [start[0] + (end[0] - start[0]) * along, start[1] + (end[1] - start[1]) * along],
          ...geometry.slice(i + 1),
        ];
      }
      throw new Error('progress beyond the route');
    }

    it('matches a segment-by-segment walk at every progress', () => {
      for (const progress of [0, 1e-9, 0.0194, 0.25, 1 / 3, 0.5, 0.75, 0.999_999, 1]) {
        const remaining = getRemainingRouteGeometry(longRoute, progress);
        const expected = walkedRemainder(longGeometry, progress);
        expect(remaining).toHaveLength(expected.length);
        expect(remaining[0][0]).toBeCloseTo(expected[0][0], 9);
        expect(remaining[0][1]).toBeCloseTo(expected[0][1], 9);
        // Every later vertex is the route's own, untouched.
        expect(remaining.slice(1)).toEqual(expected.slice(1));
      }
    });

    it('measures a route once, not on every location fix', () => {
      const measured: RouteAlternativeV2 = { ...route, geometry: [...longGeometry] };
      const asin = vi.spyOn(Math, 'asin');
      try {
        getRemainingRouteGeometry(measured, 0.1);
        expect(asin).toHaveBeenCalledTimes(longGeometry.length - 1);
        asin.mockClear();
        for (let fix = 1; fix <= 200; fix += 1) getRemainingRouteGeometry(measured, fix / 200);
        expect(asin).not.toHaveBeenCalled();

        // A reroute brings a new geometry, which is measured afresh.
        getRemainingRouteGeometry({ ...measured, geometry: longGeometry.slice(2_000) }, 0.5);
        expect(asin).toHaveBeenCalledTimes(longGeometry.length - 2_000 - 1);
      } finally {
        asin.mockRestore();
      }
    });

    it('never changes the route it is given', () => {
      const geometry: RouteAlternativeV2['geometry'] = [
        [-114.08, 51.04],
        [-114.08, 51.08],
        [-114.08, 51.12],
      ];
      const before = structuredClone(geometry);
      getRemainingRouteGeometry({ ...route, geometry }, 0.6);
      getRemainingRouteGeometry({ ...route, geometry }, 0.2, {
        latitude: 51.05,
        longitude: -114.1,
      });
      expect(geometry).toEqual(before);
    });

    it('draws the whole route when progress is not a number', () => {
      for (const progress of [Number.NaN, Number.NEGATIVE_INFINITY]) {
        expect(getRemainingRouteGeometry(longRoute, progress)).toEqual(longGeometry);
      }
    });

    it('keeps a line to draw when the route has no segments', () => {
      const point: [number, number] = [-114.08, 51.04];
      expect(getRemainingRouteGeometry({ ...route, geometry: [point] }, 0.5)).toEqual([
        point,
        point,
      ]);
      expect(getRemainingRouteGeometry({ ...route, geometry: [point, point] }, 0.5)).toEqual([
        point,
        point,
      ]);
    });
  });

  it('formats ETA, distance, and arrival time for driver scanning', () => {
    expect(formatDuration(1_215)).toBe('20 min');
    expect(formatDistance(19_660)).toBe('20 km');
    expect(formatArrivalTime(1_200, new Date(2026, 6, 15, 12, 0, 0))).toContain('12:20');
  });

  it('never shows 1000 m: a distance that rounds to a kilometre is written in kilometres', () => {
    expect(formatDistance(994.9)).toBe('990 m');
    expect(formatDistance(995)).toBe('1.0 km');
    expect(formatDistance(999.9)).toBe('1.0 km');
    expect(formatDistance(1_049)).toBe('1.0 km');
    expect(formatDistance(3)).toBe('10 m');
  });

  it('rounds tenths of a kilometre half up, as the CarPlay label does', () => {
    // The same values are asserted for `navOSSCarPlayDistanceLabel` in the Swift tests.
    expect(formatDistance(2_550)).toBe('2.6 km');
    expect(formatDistance(9_949)).toBe('9.9 km');
    expect(formatDistance(9_950)).toBe('10 km');
  });

  describe('long trips (Toronto to Vancouver: 4,392.3 km, 46 hr 4 min)', () => {
    const departure = new Date(2026, 10, 15, 10, 49, 0); // a Sunday morning, local time

    it('shows whole kilometres with a thousands separator from 10 km, one decimal below', () => {
      expect(formatDistance(4_392_300)).toBe('4,392 km');
      expect(formatDistance(1_000_000)).toBe('1,000 km');
      expect(formatDistance(10_000)).toBe('10 km');
      expect(formatDistance(9_960)).toBe('10 km');
      expect(formatDistance(9_440)).toBe('9.4 km');
      expect(formatDistance(1_000)).toBe('1.0 km');
      expect(formatDistance(640)).toBe('640 m');
    });

    it('formats in en-CA whatever the device locale: comma groups, point decimals', () => {
      expect(formatDistance(12_345_678)).toBe('12,346 km');
      expect(formatDistance(2_540)).toBe('2.5 km');
    });

    it('states durations beyond a day in days and hours', () => {
      expect(formatDuration(46 * 3_600 + 4 * 60)).toBe('1 day 22 hr');
      expect(formatDuration(24 * 3_600)).toBe('1 day');
      expect(formatDuration(49 * 3_600 + 20 * 60)).toBe('2 days 1 hr');
      expect(formatDuration(23 * 3_600 + 59 * 60)).toBe('23 hr 59 min');
      expect(formatDuration(23 * 3_600 + 59 * 60 + 50)).toBe('1 day');
    });

    it('names the arrival day when it is not today', () => {
      expect(formatArrivalTime(46 * 3_600 + 4 * 60, departure)).toMatch(/^Tue 8:53\s?a\.?m\.?$/iu);
      expect(formatArrivalTime(13 * 3_600 + 11 * 60, departure)).toMatch(/^Mon 12:00\s?a\.?m\.?/iu);
      expect(formatArrivalTime(13 * 3_600 + 10 * 60, departure)).toMatch(/^11:59\s?p\.?m\.?$/iu);
      expect(formatArrivalTime(10 * 24 * 3_600, departure)).toMatch(/^Nov 25 10:49\s?a\.?m\.?$/iu);
    });

    it('reads bare highway numbers in the via summary as highways', () => {
      const highway = (roadName: string, distanceMeters: number) => ({
        ...route.steps[0],
        distanceMeters,
        roadName,
      });
      expect(
        routeViaLabel({ ...route, steps: [highway('17', 900_000), highway('1', 2_400_000)] }),
      ).toBe('via Highway 1 / Highway 17');
      expect(
        routeViaLabel({
          ...route,
          steps: [highway('Highway 401 Express', 9_000), highway('17A', 800)],
        }),
      ).toBe('via Highway 401 Express / Highway 17A');
    });
  });

  it('shows meaningful live traffic delay without sub-minute noise', () => {
    expect(formatTrafficDelay(300)).toBe('+5 min traffic');
    expect(formatTrafficDelay(29)).toBeUndefined();
  });

  it('shares one readable sentence with the arrival time, duration and distance', () => {
    const message = buildEtaShareMessage(
      'Calgary Tower',
      1_200,
      19_660,
      new Date(2026, 6, 15, 12, 0, 0),
    );

    expect(message).toBe(
      `I'm heading to Calgary Tower. ETA ${formatArrivalTime(1_200, new Date(2026, 6, 15, 12, 0, 0))} (20 min, 20 km).`,
    );
    expect(message).toMatch(/ETA 12:20/);
    expect(message).not.toMatch(/-114|51\.0|track/i);
  });

  it('summarizes the major roads used by an alternative', () => {
    expect(routeViaLabel(route)).toBe('via Airport Trail NE / Centre Street');
  });

  describe('companion directions list', () => {
    const step = (
      distanceMeters: number,
      instruction: string,
      maneuverType: string,
      roadName: string,
    ): RouteAlternativeV2['steps'][number] => ({
      distanceMeters,
      durationSeconds: distanceMeters / 10,
      geometry: [
        [-114.08, 51.04],
        [-114.07, 51.05],
      ],
      instruction,
      maneuverType,
      roadName,
    });
    const cityRoute: RouteAlternativeV2 = {
      ...route,
      steps: [
        step(400, 'Head north on Centre Street.', 'depart', 'Centre Street'),
        step(1_200, 'Turn right onto 16 Avenue NE.', 'turn', '16 Avenue NE'),
        step(3_000, 'Keep left.', 'fork', 'Deerfoot Trail'),
        step(0, 'You have arrived at your destination.', 'arrive', ''),
      ],
    };

    it('lists every maneuver ahead with live distance first and leg lengths after', () => {
      expect(getUpcomingManeuvers(cityRoute, 0, 260)).toEqual([
        {
          distanceMeters: 260,
          instruction: 'Turn right onto 16 Avenue NE.',
          maneuverType: 'turn',
          roadName: '',
          stepIndex: 1,
        },
        {
          distanceMeters: 1_200,
          instruction: 'Keep left.',
          maneuverType: 'fork',
          roadName: 'Deerfoot Trail',
          stepIndex: 2,
        },
        {
          distanceMeters: 3_000,
          instruction: 'You have arrived at your destination.',
          maneuverType: 'arrive',
          roadName: '',
          stepIndex: 3,
        },
      ]);
    });

    it('starts at the same maneuver the guidance banner announces', () => {
      for (const traversed of [0, 1, 2, 3]) {
        expect(getUpcomingManeuvers(cityRoute, traversed, 100)[0].instruction).toBe(
          getUpcomingGuidanceStep(cityRoute, traversed)?.instruction,
        );
      }
    });

    it('drops passed maneuvers and keeps only arrival on the final leg', () => {
      expect(getUpcomingManeuvers(cityRoute, 2, 900).map(({ stepIndex }) => stepIndex)).toEqual([
        3,
      ]);
      expect(getUpcomingManeuvers(cityRoute, 9, 0).map(({ stepIndex }) => stepIndex)).toEqual([3]);
      expect(getUpcomingManeuvers({ ...cityRoute, steps: [] }, 0, 0)).toEqual([]);
    });

    it('never reports a negative live distance', () => {
      expect(getUpcomingManeuvers(cityRoute, 0, -5)[0].distanceMeters).toBe(0);
    });

    it('omits a road name the instruction already states', () => {
      expect(distinctRoadName('Turn right onto 16 Avenue NE.', '16 avenue ne')).toBe('');
      expect(distinctRoadName('Keep left.', ' Deerfoot Trail ')).toBe('Deerfoot Trail');
      expect(distinctRoadName('Keep left.', '   ')).toBe('');
    });
  });
});

describe('route traffic label', () => {
  const valhalla = {
    attribution: 'Routing by Valhalla using OpenStreetMap data' as const,
    id: 'valhalla-self-hosted' as const,
    mode: 'production' as const,
    traffic: 'unavailable' as const,
  };
  const community = {
    ...valhalla,
    traffic: 'live' as const,
    trafficSource: {
      attribution: 'Traffic from opted-in NavOSS drivers' as const,
      id: 'navoss-community' as const,
    },
  };

  it('says there is no live traffic unless a source provides it', () => {
    expect(routeTrafficLabel(valhalla, {})).toBe('No live traffic');
    expect(routeTrafficLabel(undefined, undefined)).toBe('No live traffic');
  });

  it('credits community traffic only on a route it observed', () => {
    expect(
      routeTrafficLabel(community, {
        congestion: ['slow'],
        traffic: { delaySeconds: 60, observedFraction: 0.4, typicalDurationSeconds: 600 },
      }),
    ).toBe('Traffic from opted-in NavOSS drivers');
    expect(routeTrafficLabel(community, {})).toBe('No live traffic on this route');
  });

  it('says when community traffic was updated, from the oldest release it used, not the request', () => {
    const observed = new Date(2026, 10, 13, 18, 0, 0);
    const label = routeTrafficLabel(community, {
      congestion: ['slow'],
      traffic: {
        delaySeconds: 60,
        observedFraction: 0.4,
        oldestObservedAt: observed.toISOString(),
        snapshotAt: new Date(observed.getTime() + 300_000).toISOString(),
        typicalDurationSeconds: 600,
      },
    });
    // The oldest publication boundary used, said as an update time, not as when anyone drove.
    expect(label).toMatch(/^Traffic from opted-in NavOSS drivers · updated 6:00/);
    expect(label).not.toContain('6:05');
    expect(label).not.toContain('as of');
    // An unobserved alternative claims no traffic, so no freshness either.
    expect(routeTrafficLabel(community, {})).toBe('No live traffic on this route');
  });

  it('keeps the provider traffic wording', () => {
    const mapbox = {
      attribution: 'Routing and traffic by Mapbox' as const,
      id: 'mapbox-traffic' as const,
      mode: 'production' as const,
      traffic: 'live' as const,
    };
    expect(
      routeTrafficLabel(mapbox, { traffic: { delaySeconds: 300, typicalDurationSeconds: 600 } }),
    ).toBe('+5 min traffic');
    expect(
      routeTrafficLabel(mapbox, { traffic: { delaySeconds: 0, typicalDurationSeconds: 600 } }),
    ).toBe('Live traffic');
  });
});
