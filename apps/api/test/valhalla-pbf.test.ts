import { fixtureValue } from '../../../packages/contracts/test/fixture-value.js';
import {
  RouteAlternativeV2Schema,
  RouteResponseV2Schema,
  RouteRequestV2Schema,
  type RouteRequest,
} from '@navoss/contracts';
import protobuf from 'protobufjs/light.js';
import { describe, expect, it, vi } from 'vitest';
import descriptor from '../src/valhalla-proto-3.8.2.json' with { type: 'json' };
import {
  buildValhallaPbfRequest,
  normalizeValhallaPbfResponse,
  parseValhallaPbf,
  ValhallaDecodeError,
} from '../src/valhalla-pbf.js';
import { createServiceCoverage, ProblemDetailsSchema } from '@navoss/contracts';
import { buildApp } from '../src/app.js';
import {
  createValhallaRouteProvider,
  RouteNotFoundError,
  RouteProviderError,
} from '../src/route-provider.js';
import noPath from './fixtures/valhalla/toronto-island-no-path.json' with { type: 'json' };
import calgary from './fixtures/valhalla/calgary-deerfoot-glenmore.json' with { type: 'json' };
import stoney from './fixtures/valhalla/calgary-stoney-airport.json' with { type: 'json' };
import vancouver from './fixtures/valhalla/vancouver-highway-interchange.json' with { type: 'json' };
import toronto from './fixtures/valhalla/toronto-403-401-interchanges.json' with { type: 'json' };
import montreal from './fixtures/valhalla/montreal-a520-a40-a15.json' with { type: 'json' };
import local382 from './fixtures/valhalla/calgary-deerfoot-glenmore-local382.json' with { type: 'json' };
import directionsOnly from './fixtures/valhalla/calgary-directions-only.json' with { type: 'json' };
import legacy from './fixtures/valhalla/calgary-legacy-osrm.json' with { type: 'json' };
import waypointBreak from './fixtures/valhalla/calgary-waypoint-break.json' with { type: 'json' };
import waypointThrough from './fixtures/valhalla/calgary-waypoint-through.json' with { type: 'json' };
import roundabout from './fixtures/valhalla/calgary-roundabout.json' with { type: 'json' };
import roundabout382 from './fixtures/valhalla/calgary-roundabout-local382.json' with { type: 'json' };
const ApiType = protobuf.Root.fromJSON(descriptor.schema).lookupType('valhalla.Api');
const bytes = (response: unknown) =>
  ApiType.encode(
    ApiType.fromObject(response as Record<string, unknown>),
  ).finish() as Uint8Array<ArrayBuffer>;
const request: RouteRequest = calgary.request;
describe('real Valhalla lossless response fixtures', () => {
  it.each([
    ['Calgary Deerfoot/Glenmore', calgary],
    ['Calgary Stoney/airport', stoney],
    ['Metro Vancouver highway interchanges', vancouver],
    ['exact production 3.8.2 image', local382],
  ] as const)(
    'decodes %s into a valid route with actual lanes and posted-limit status',
    (_name, fixture) => {
      const routes = parseValhallaPbf(bytes(fixture.response));
      expect(routes[0]?.steps.some((step) => (step.lanes?.length ?? 0) > 0)).toBe(true);
      expect(routes[0]?.speedLimits?.length).toBe(fixtureValue(routes[0]).geometry.length - 1);
      expect(routes[0]?.speedLimits).toContainEqual({ status: 'unknown' });
      expect(
        routes[0]?.speedLimits?.every((limit) => limit.status !== 'known' || limit.kph > 0),
      ).toBe(true);
      expect(
        RouteResponseV2Schema.safeParse({
          degraded: false,
          generatedAt: fixture.capturedAt,
          routes,
          source: {
            attribution: 'Routing by Valhalla using OpenStreetMap data',
            id: 'valhalla-self-hosted',
            mode: 'production',
            traffic: 'unavailable',
          },
        }).success,
      ).toBe(true);
    },
  );
  it('keeps lane order, valid/active state and signposts associated with the maneuver, not a later intersection', () => {
    const route = fixtureValue(parseValhallaPbf(bytes(calgary.response))[0]);
    const exit = fixtureValue(route.steps.find((step) => step.exitNumber === '248'));
    expect(exit.lanes).toEqual([
      { indications: ['straight'], valid: false, active: false },
      { indications: ['straight'], valid: false, active: false },
      { indications: ['right'], valid: true, active: true, validIndication: 'right' },
    ]);
    expect(exit.signpostToward).toEqual(['Glenmore Trail']);
    expect(exit.maneuverModifier).toBe('slight right');
    expect(route.steps.find((step) => step.roadName === '19 Street NE')).not.toHaveProperty(
      'lanes',
    );
    expect(
      route.steps.find((step) => step.roadName === '16 Avenue NE')?.lanes?.[0]?.validIndication,
    ).toBe('left');
    const fork = fixtureValue(route.steps.find((step) => step.exitNumber === '248B'));
    expect(fork.lanes?.[0]).toEqual({
      indications: ['slight_left', 'slight_right'],
      valid: true,
      active: true,
      validIndication: 'slight_right',
    });
    expect(
      route.steps.find((step) => step.signpostBranch?.includes('Deerfoot Trail'))?.signpostToward,
    ).toEqual(['Fort Macleod']);
  });
  it('keeps lanes, exit numbers and signposts on recorded Ontario 400-series interchanges', () => {
    const route = fixtureValue(parseValhallaPbf(bytes(toronto.response))[0]);
    const steps = route.steps;
    const express = fixtureValue(
      steps.find((step) => step.signpostBranch?.includes('401 East Express')),
    );
    // The sign reads "401 EAST / EST EXPRESS"; drivers see and hear the English direction once.
    expect(express.signpostBranch).toEqual(['401 East Express']);
    expect(express.signpost).toBe('401 East Express');
    expect(express.lanes?.map((lane) => lane.active)).toEqual([true, true, true, false]);
    const collector = fixtureValue(
      steps.find((step) => step.signpostToward?.includes('Islington Avenue')),
    );
    expect(collector.signpostToward).toEqual([
      'Islington Avenue',
      'Weston Road',
      'Black Creek Drive',
    ]);
    expect(collector.currentRoadName).toContain('Highway 401 Collector');
    const exit = fixtureValue(steps.find((step) => step.exitNumber === '380'));
    expect(exit.instruction).toBe('Take exit 380 onto Brimley Road South.');
    expect(exit.signpostBranch).toEqual(['Brimley Road South', 'Progress Avenue']);
    expect(exit.lanes?.filter((lane) => lane.active)).toHaveLength(1);
    expect(steps.filter((step) => (step.lanes?.length ?? 0) > 0).length).toBeGreaterThanOrEqual(4);
    expect(route.distanceMeters).toBeGreaterThan(40_000);
    expect(route.distanceMeters).toBeLessThan(50_000);
  });
  it('keeps Quebec French names and French-only signs as signed on a recorded Montreal route', () => {
    const route = fixtureValue(parseValhallaPbf(bytes(montreal.response))[0]);
    const exit70 = fixtureValue(route.steps.find((step) => step.exitNumber === '70'));
    expect(exit70.instruction).toBe(
      'Keep right to take exit 70 onto 15/Autoroute des Laurentides toward Laval.',
    );
    // A French-only sign has no English twin to collapse into; drivers see what is posted.
    expect(exit70.signpostBranch).toEqual(['15 Nord']);
    expect(exit70.signpostToward).toEqual(['Laval']);
    expect(
      route.steps.filter((step) => (step.lanes?.length ?? 0) > 0).length,
    ).toBeGreaterThanOrEqual(3);
    expect(route.steps.map((step) => step.instruction)).toContain(
      'Bear right onto Boulevard de la Concorde Ouest.',
    );
    expect(route.steps.some((step) => step.instruction.includes('Rond-point Dorval'))).toBe(true);
  });
  it('retains real Vancouver branch and toward text separately rather than splitting mixed OSRM destinations', () => {
    const route = fixtureValue(parseValhallaPbf(bytes(vancouver.response))[0]);
    const exit = fixtureValue(route.steps.find((step) => step.exitNumber === '23B'));
    expect(exit.signpostBranch).toEqual(['99 North']);
    expect(exit.signpostToward).toEqual(['Vancouver-YVR International Airport', 'Vancouver']);
    expect(exit.currentRoadName).toContain('Highway 99');
    expect(exit.lanes?.map((lane) => lane.active)).toEqual([false, false, true]);
    expect(exit.bearingBeforeDegrees).toBe(270);
    expect(exit.bearingAfterDegrees).toBe(279);
  });
  it('returns a valid base route when the real response has no trip/lanes/speed metadata', () => {
    const route = fixtureValue(parseValhallaPbf(bytes(directionsOnly.response))[0]);
    expect(RouteAlternativeV2Schema.safeParse(route).success).toBe(true);
    expect(route.steps.every((step) => step.lanes === undefined)).toBe(true);
    expect(route).not.toHaveProperty('speedLimits');
    expect(route).not.toHaveProperty('speedLimitsKph');
  });
  it('omits malformed optional fields without losing the decoded route', () => {
    const response = structuredClone(calgary.response);
    const exit = fixtureValue(
      fixtureValue(fixtureValue(response.directions.routes[0]).legs[0]).maneuver.find(
        (maneuver) => 'sign' in maneuver && maneuver.sign.exitNumbers[0]?.text === '248',
      ),
    );
    const pathIndex = 'beginPathIndex' in exit ? fixtureValue(exit.beginPathIndex) : 0;
    const edge = fixtureValue(
      fixtureValue(fixtureValue(fixtureValue(response.trip.routes[0]).legs[0]).node[pathIndex - 1])
        .edge,
    );
    const malformed = response as unknown as {
      trip: {
        routes: {
          legs: {
            node: {
              edge: {
                turnLanes: unknown;
                endHeading: unknown;
              };
            }[];
          }[];
        }[];
      };
      directions: {
        routes: {
          legs: {
            maneuver: Record<string, unknown>[];
          }[];
        }[];
      };
    };
    fixtureValue(
      fixtureValue(fixtureValue(malformed.trip.routes[0]).legs[0]).node[pathIndex - 1],
    ).edge.turnLanes = 'not lanes';
    fixtureValue(
      fixtureValue(fixtureValue(malformed.trip.routes[0]).legs[0]).node[pathIndex - 1],
    ).edge.endHeading = 'not a bearing';
    const malformedExit = fixtureValue(
      fixtureValue(fixtureValue(malformed.directions.routes[0]).legs[0]).maneuver.find(
        (maneuver) => maneuver.beginPathIndex === pathIndex,
      ),
    );
    malformedExit.roundaboutExitCount = 'third';
    malformedExit.sign = { exitNumbers: 'not sign elements' };
    expect(edge).toBeDefined();
    const route = fixtureValue(normalizeValhallaPbfResponse(response)[0]);
    const step = fixtureValue(
      route.steps.find((candidate) => candidate.instruction === exit.textInstruction),
    );
    expect(step).not.toHaveProperty('lanes');
    expect(step).not.toHaveProperty('bearingBeforeDegrees');
    expect(step).not.toHaveProperty('roundaboutExit');
    expect(step).not.toHaveProperty('exitNumber');
    expect(RouteAlternativeV2Schema.safeParse(route).success).toBe(true);
  });
  it('keeps a due-north heading, which protobuf leaves off the wire and Valhalla can round to 360', () => {
    // Recorded routes: 17A Street NE runs due north and the road before 16 Avenue NE ends due
    // north, so both edge headings are 0 and absent once encoded; Peacekeepers Way SW starts
    // just west of north, which Valhalla reports as 360 on the first maneuver (path index 0,
    // also absent).
    const route = fixtureValue(parseValhallaPbf(bytes(calgary.response))[0]);
    const step = (instruction: string) =>
      fixtureValue(route.steps.find((candidate) => candidate.instruction === instruction));
    expect(step('Turn left onto 17A Street NE.')).toMatchObject({
      bearingAfterDegrees: 0,
      bearingBeforeDegrees: 89,
    });
    expect(step('Turn left onto 1/16 Avenue NE.')).toMatchObject({
      bearingAfterDegrees: 271,
      bearingBeforeDegrees: 0,
    });
    // Nothing is driven after arriving or before departing: those stay missing.
    expect(route.steps.at(-1)).not.toHaveProperty('bearingAfterDegrees');
    expect(route.steps[0]).not.toHaveProperty('bearingBeforeDegrees');
    expect(RouteAlternativeV2Schema.safeParse(route).success).toBe(true);

    const departure = fixtureValue(
      fixtureValue(parseValhallaPbf(bytes(roundabout.response))[0]).steps[0],
    );
    expect(departure.instruction).toBe('Drive north on Peacekeepers Way SW.');
    expect(departure.bearingAfterDegrees).toBe(0);
    expect(departure).not.toHaveProperty('bearingBeforeDegrees');
  });
  it('does not read a later maneuver without a path index as the start of the route', () => {
    const response = structuredClone(calgary.response) as unknown as {
      directions: { routes: { legs: { maneuver: Record<string, unknown>[] }[] }[] };
    };
    const maneuver = fixtureValue(
      fixtureValue(fixtureValue(response.directions.routes[0]).legs[0]).maneuver[1],
    );
    delete maneuver.beginPathIndex;
    const step = fixtureValue(fixtureValue(normalizeValhallaPbfResponse(response)[0]).steps[1]);
    expect(step.instruction).toBe('Turn right onto 12 Avenue NE.');
    expect(step).not.toHaveProperty('bearingBeforeDegrees');
    expect(step).not.toHaveProperty('lanes');
    expect(step.bearingAfterDegrees).toBe(60);
  });
  it('distinguishes unlimited limits from unknown without changing the legacy zero semantics', () => {
    const response = structuredClone(calgary.response);
    fixtureValue(
      fixtureValue(fixtureValue(response.trip.routes[0]).legs[0]).shapeAttributes,
    ).speedLimit[0] = 255;
    const route = fixtureValue(parseValhallaPbf(bytes(response))[0]);
    expect(route.speedLimits?.[0]).toEqual({ status: 'unlimited' });
    expect(route.speedLimitsKph?.[0]).toBe(0);
  });
  it('drops unaligned speed annotations instead of assigning a limit to the wrong segment', () => {
    const response = structuredClone(calgary.response);
    fixtureValue(
      fixtureValue(fixtureValue(response.trip.routes[0]).legs[0]).shapeAttributes,
    ).speedLimit.pop();
    const route = fixtureValue(parseValhallaPbf(bytes(response))[0]);
    expect(route).not.toHaveProperty('speedLimits');
    expect(route).not.toHaveProperty('speedLimitsKph');
  });
  it('keeps default break arrivals but suppresses intermediate arrival/departure for a real through waypoint', () => {
    const stopped = fixtureValue(parseValhallaPbf(bytes(waypointBreak.response))[0]);
    const through = fixtureValue(parseValhallaPbf(bytes(waypointThrough.response))[0]);
    expect(stopped.steps.filter((step) => step.maneuverType === 'arrive')).toHaveLength(2);
    expect(stopped.steps.filter((step) => step.maneuverType === 'depart')).toHaveLength(2);
    expect(through.steps.filter((step) => step.maneuverType === 'arrive')).toHaveLength(1);
    expect(through.steps.filter((step) => step.maneuverType === 'depart')).toHaveLength(1);
    for (const route of [stopped, through])
      expect(route.speedLimits?.length).toBe(route.geometry.length - 1);
  });
  it.each([
    [roundabout, 1],
    [roundabout382, 2],
  ] as const)(
    'preserves the actual roundabout exit number from its source graph',
    (fixture, exit) => {
      const route = fixtureValue(parseValhallaPbf(bytes(fixture.response))[0]);
      expect(route.steps.find((step) => step.maneuverType === 'roundabout')?.roundaboutExit).toBe(
        exit,
      );
    },
  );
  it('does not mistake departure side-of-street for a turn modifier', () => {
    const route = fixtureValue(parseValhallaPbf(bytes(calgary.response))[0]);
    expect(route.steps[0]?.maneuverType).toBe('depart');
    expect(route.steps[0]).not.toHaveProperty('maneuverModifier');
  });
  it('changes route identity when route guidance metadata changes', () => {
    const response = structuredClone(calgary.response);
    const exit = fixtureValue(
      fixtureValue(fixtureValue(response.directions.routes[0]).legs[0]).maneuver.find(
        (maneuver) => 'sign' in maneuver && maneuver.sign.exitNumbers[0]?.text === '248',
      ),
    );
    const pathIndex = fixtureValue('beginPathIndex' in exit ? exit.beginPathIndex : undefined);
    const approach = fixtureValue(
      fixtureValue(fixtureValue(fixtureValue(response.trip.routes[0]).legs[0]).node[pathIndex - 1])
        .edge,
    );
    const activeLane = fixtureValue(approach.turnLanes.find((lane) => lane.state === 2));
    activeLane.state = 1;
    const modified = fixtureValue(parseValhallaPbf(bytes(response))[0]);
    const original = fixtureValue(parseValhallaPbf(bytes(calgary.response))[0]);
    expect(modified.steps.find((step) => step.exitNumber === '248')?.lanes?.at(-1)?.active).toBe(
      false,
    );
    expect(original.steps.find((step) => step.exitNumber === '248')?.lanes?.at(-1)?.active).toBe(
      true,
    );
    expect(modified.id).not.toBe(original.id);
  });
  it('rejects corrupt base geometry for the provider fallback, not as optional enrichment', () => {
    const response = structuredClone(calgary.response);
    fixtureValue(fixtureValue(response.directions.routes[0]).legs[0]).shape = 'invalid';
    expect(() => parseValhallaPbf(bytes(response))).toThrow(ValhallaDecodeError);
  });
});
describe('lossless Valhalla provider failure policy', () => {
  it('requests the required options and returns a real interchange route in one upstream call', async () => {
    const fetchImplementation = vi.fn((_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      expect(init?.headers).toEqual({ 'Content-Type': 'application/x-protobuf' });
      expect(init?.body).toBeInstanceOf(Uint8Array);
      return Promise.resolve(new Response(bytes(local382.response)));
    });
    const provider = createValhallaRouteProvider({
      endpoint: 'http://valhalla.test/route',
      fetchImplementation,
    });
    const routes = fixtureValue(
      await provider.getEnrichedRoutes?.({
        ...request,
        originHeadingDegrees: 25,
        originHorizontalAccuracyMeters: 8,
        waypoints: [{ latitude: 51.065, longitude: -114.08 }],
      }),
    );
    expect(fetchImplementation).toHaveBeenCalledOnce();
    const sent = ApiType.toObject(
      ApiType.decode(
        fixtureValue(fixtureValue(fetchImplementation.mock.calls[0])[1]).body as Uint8Array,
      ),
    );
    expect(sent).toMatchObject({
      options: {
        format: 3,
        costingType: 10,
        language: 'en-US',
        units: 0,
        turnLanes: true,
        roundaboutExits: true,
        pbfFieldSelector: { directions: true, trip: true, options: false },
        filterAttributes: ['shape_attributes.speed_limit'],
        locations: [
          { ll: { lat: 51.0626, lng: -114.0201 }, heading: 25, headingTolerance: 45, radius: 16 },
          { ll: { lat: 51.065, lng: -114.08 } },
          { ll: { lat: 50.9932, lng: -114.0943 } },
        ],
      },
    });
    expect(routes[0]?.steps.find((step) => step.exitNumber === '248')?.lanes?.length).toBe(3);
    expect(provider.isEnrichmentDegraded?.()).toBe(false);
  });
  it.each(['transport', 'HTTP error', 'Valhalla error status'] as const)(
    'does not retry a %s failure',
    async (kind) => {
      const fetchImplementation = vi.fn(() =>
        kind === 'transport'
          ? Promise.reject(new Error('transport failure'))
          : Promise.resolve(
              kind === 'HTTP error'
                ? new Response('unavailable', { status: 503 })
                : new Response(bytes({ info: { errors: [{ code: 442 }] } })),
            ),
      );
      const onDecodeFailure = vi.fn();
      const provider = createValhallaRouteProvider({
        endpoint: 'http://valhalla.test/route',
        fetchImplementation,
        onDecodeFailure,
      });
      await expect(provider.getEnrichedRoutes?.(request)).rejects.toBeInstanceOf(
        RouteProviderError,
      );
      expect(fetchImplementation).toHaveBeenCalledOnce();
      expect(onDecodeFailure).not.toHaveBeenCalled();
      expect(provider.isEnrichmentDegraded?.()).toBe(false);
    },
  );
  it('does not retry a response-body transport failure after headers arrived', async () => {
    const response = new Response('unreadable body');
    vi.spyOn(response, 'arrayBuffer').mockRejectedValue(new TypeError('body transport failed'));
    const fetchImplementation = vi.fn(() => Promise.resolve(response));
    const onDecodeFailure = vi.fn();
    const provider = createValhallaRouteProvider({
      endpoint: 'http://valhalla.test/route',
      fetchImplementation,
      onDecodeFailure,
    });
    await expect(provider.getEnrichedRoutes?.(request)).rejects.toBeInstanceOf(RouteProviderError);
    expect(fetchImplementation).toHaveBeenCalledOnce();
    expect(onDecodeFailure).not.toHaveBeenCalled();
  });
  it('preserves a through waypoint in the single legacy-format decode fallback', async () => {
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(new Uint8Array([255])))
      .mockResolvedValueOnce(new Response(JSON.stringify(legacy.response)));
    const provider = createValhallaRouteProvider({
      endpoint: 'http://valhalla.test/route',
      fetchImplementation,
    });
    await provider.getEnrichedRoutes?.(RouteRequestV2Schema.parse(waypointThrough.request));
    const fallbackBody = fixtureValue(fixtureValue(fetchImplementation.mock.calls[1])[1]).body;
    expect(typeof fallbackBody).toBe('string');
    const fallbackPayload: unknown = JSON.parse(fallbackBody as string);
    expect(fallbackPayload).toHaveProperty('locations.1.type', 'through');
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
  });
  it('makes exactly one legacy fallback on a received but undecodable base route and logs only the error name', async () => {
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(new Uint8Array([255])))
      .mockResolvedValueOnce(new Response(JSON.stringify(legacy.response)))
      .mockResolvedValueOnce(new Response(bytes(local382.response)));
    const onDecodeFailure = vi.fn();
    const provider = createValhallaRouteProvider({
      endpoint: 'http://valhalla.test/route',
      fetchImplementation,
      onDecodeFailure,
    });
    const routes = fixtureValue(await provider.getEnrichedRoutes?.(request));
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
    expect(typeof fetchImplementation.mock.calls[1]?.[1]?.body).toBe('string');
    expect(routes[0]?.steps.every((step) => step.lanes === undefined)).toBe(true);
    expect(provider.isEnrichmentDegraded?.()).toBe(true);
    expect(onDecodeFailure).toHaveBeenCalledExactlyOnceWith('ValhallaDecodeError');
    await provider.getEnrichedRoutes?.(request);
    expect(provider.isEnrichmentDegraded?.()).toBe(false);
  });
  it('keeps the legacy request format unchanged even after successful v2 enrichment', async () => {
    const fetchImplementation = vi.fn((_input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      Promise.resolve(
        new Response(
          typeof init?.body === 'string'
            ? JSON.stringify(legacy.response)
            : bytes(local382.response),
        ),
      ),
    );
    const provider = createValhallaRouteProvider({
      endpoint: 'http://valhalla.test/route',
      fetchImplementation,
    });
    await provider.getEnrichedRoutes?.(request);
    const routes = await provider.getRoutes(request);
    expect(
      JSON.parse(fixtureValue(fixtureValue(fetchImplementation.mock.calls[1])[1]).body as string),
    ).toMatchObject({
      format: 'osrm',
      turn_lanes: true,
      shape_format: 'geojson',
    });
    expect(
      routes[0]?.steps.every((step) => !('lanes' in step) && !('currentRoadName' in step)),
    ).toBe(true);
  });
  it('correlates heading/radius only to the first location and preserves zero-valued costing preferences', () => {
    const sent = ApiType.toObject(
      ApiType.decode(
        buildValhallaPbfRequest({
          ...request,
          alternatives: 2,
          originHeadingDegrees: 359.9,
          preferences: {
            avoidFerries: true,
            avoidHighways: true,
            avoidTolls: true,
            avoidUnpaved: true,
          },
        }),
      ),
    );
    expect(sent).toHaveProperty('options.locations.0.heading', 0);
    expect(sent).not.toHaveProperty('options.locations.1.heading');
    expect(sent).toHaveProperty('options.costings.10.options', {
      excludeUnpaved: true,
      useFerry: 0,
      useHighways: 0,
      useTolls: 0,
    });
    expect(sent).not.toHaveProperty('options.dateTime');
  });
});

describe('no road route', () => {
  const recorded = (status: number, body: BodyInit) =>
    vi.fn<typeof fetch>(() => Promise.resolve(new Response(body, { status })));
  const islandTrip = noPath.request;

  it('reads the recorded protobuf 442 as no road route, not an outage', async () => {
    expect(noPath.pbf.decoded).toEqual({ info: { errors: [{ code: 442 }] } });
    const provider = createValhallaRouteProvider({
      endpoint: 'http://valhalla.test/route',
      fetchImplementation: recorded(400, Buffer.from(noPath.pbf.bodyBase64, 'base64')),
    });
    await expect(provider.getEnrichedRoutes?.(islandTrip)).rejects.toBeInstanceOf(
      RouteNotFoundError,
    );
  });

  it('reads the recorded JSON 442 on the legacy path the same way', async () => {
    expect(noPath.json.body.error_code).toBe(442);
    const provider = createValhallaRouteProvider({
      endpoint: 'http://valhalla.test/route',
      fetchImplementation: recorded(400, JSON.stringify(noPath.json.body)),
    });
    await expect(provider.getRoutes(islandTrip)).rejects.toBeInstanceOf(RouteNotFoundError);
  });

  it('keeps other upstream failures as outages', async () => {
    const otherError = JSON.stringify({ ...noPath.json.body, error_code: 154 });
    const provider = createValhallaRouteProvider({
      endpoint: 'http://valhalla.test/route',
      fetchImplementation: recorded(400, otherError),
    });
    const failure = await provider.getRoutes(islandTrip).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RouteProviderError);
    expect(failure).not.toBeInstanceOf(RouteNotFoundError);
    const unavailable = createValhallaRouteProvider({
      endpoint: 'http://valhalla.test/route',
      fetchImplementation: recorded(503, 'busy'),
    });
    const outage = await unavailable
      .getEnrichedRoutes?.(islandTrip)
      .catch((error: unknown) => error);
    expect(outage).not.toBeInstanceOf(RouteNotFoundError);
  });

  it('tells the driver there is no road route, in a problem shipped builds parse', async () => {
    const app = await buildApp({
      coverage: createServiceCoverage(['ontario']),
      coverageReadiness: null,
      routeProvider: createValhallaRouteProvider({
        endpoint: 'http://valhalla.test/route',
        fetchImplementation: vi.fn<typeof fetch>((_input, init) =>
          Promise.resolve(
            init?.body instanceof Uint8Array
              ? new Response(Buffer.from(noPath.pbf.bodyBase64, 'base64'), { status: 400 })
              : new Response(JSON.stringify(noPath.json.body), { status: 400 }),
          ),
        ),
      }),
      searchProvider: { search: () => Promise.reject(new Error('unused')) },
    });
    try {
      for (const version of ['v1', 'v2']) {
        const response = await app.inject({
          method: 'POST',
          payload: islandTrip,
          url: `/${version}/routes`,
        });
        expect(response.statusCode, version).toBe(422);
        expect(ProblemDetailsSchema.parse(response.json())).toMatchObject({
          code: 'invalid_request',
          detail:
            'No road connects these places. Some are reached only by air, by water or by a winter road.',
          title: 'No road route',
        });
      }
    } finally {
      await app.close();
    }
  });
});
