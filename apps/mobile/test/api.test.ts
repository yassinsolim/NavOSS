import type { RouteResponse, RouteResponseV2 } from '@navoss/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  buildSearchRequest,
  CONTRIBUTION_TIMEOUT_MS,
  fetchOfficialRoadEvents,
  fetchOfficialSafetyCameras,
  fetchRoadEvents,
  fetchRoutes,
  fetchSafetyCameras,
  fetchSafetyFacilities,
  fetchTrafficCameras,
  NavOssApiError,
  reserveGooglePlaceQuery,
  resolveApiBaseUrl,
  routeResponseFromV1,
  searchPlaces,
  submitContribution,
} from '../src/lib/api.js';
import {
  routeChoiceAccessibilityLabel,
  routeTrafficLabel,
} from '../src/features/navigation/route-progress.js';
import disconnectedProvinces from './fixtures/routes-v2/disconnected-provinces-400.json' with { type: 'json' };
import { recordedRoutes } from './route-fixtures.js';
import ontarioRoadEvents from './fixtures/road-events/v2-events-ontario-2026-11-15.json' with { type: 'json' };

const ROUTE_REQUEST = {
  alternatives: 0,
  destination: { latitude: 50.9881, longitude: -114.094978 },
  origin: { latitude: 51.01428, longitude: -114.005743 },
  preferences: {
    avoidFerries: false,
    avoidHighways: false,
    avoidTolls: false,
    avoidUnpaved: false,
  },
};

describe('fetchRoutes against recorded /v2/routes responses', () => {
  it('accepts the real Calgary interchange response with its lanes and signposts', async () => {
    const urls: string[] = [];
    const response = await fetchRoutes(ROUTE_REQUEST, {
      baseUrl: 'http://127.0.0.1:3004',
      fetchImplementation: async (input) => {
        urls.push(String(input));
        return new Response(JSON.stringify(recordedRoutes('calgary-deerfoot-glenmore.v2')));
      },
    });
    expect(urls).toEqual(['http://127.0.0.1:3004/v2/routes']);
    const exit = response.routes[0]?.steps[1];
    expect(exit).toMatchObject({
      exitNumber: '248',
      maneuverModifier: 'slight right',
      signpostToward: ['Glenmore Trail'],
    });
    expect(exit?.lanes?.map((lane) => lane.valid)).toEqual([false, false, true]);
    expect(response.routes[0]?.speedLimits?.some((limit) => limit.status === 'unknown')).toBe(true);
  });

  it('presents Valhalla multi-name roads and the arrival step readably', async () => {
    const response = await fetchRoutes(ROUTE_REQUEST, {
      baseUrl: 'http://127.0.0.1:3004',
      fetchImplementation: async () =>
        new Response(JSON.stringify(recordedRoutes('calgary-deerfoot-glenmore.v2'))),
    });
    const instructions = response.routes.flatMap((route) =>
      route.steps.map((step) => step.instruction),
    );
    expect(instructions).toContain('Drive southwest on Highway 2 / Deerfoot Trail SE.');
    expect(instructions).not.toContain('You have arrived at your destination.');
    expect(instructions.some((text) => /\w\/\w/.test(text))).toBe(false);
    expect(response.routes[0]?.steps.at(-1)?.instruction).toBe('Your destination is ahead.');
  });

  it('accepts the real Metro Vancouver interchange response', async () => {
    const response = await fetchRoutes(ROUTE_REQUEST, {
      baseUrl: 'http://127.0.0.1:3004',
      fetchImplementation: async () =>
        new Response(JSON.stringify(recordedRoutes('vancouver-bc91-highway99.v2'))),
    });
    expect(response.routes[0]?.steps[1]?.exitNumber).toBe('23B');
  });

  it('falls back to /v1/routes on a server without /v2/routes and keeps the v2 speech meaning', async () => {
    const urls: string[] = [];
    const response = await fetchRoutes(ROUTE_REQUEST, {
      baseUrl: 'http://127.0.0.1:3004',
      fetchImplementation: async (input) => {
        urls.push(String(input));
        return String(input).endsWith('/v2/routes')
          ? new Response(JSON.stringify({ status: 404, title: 'Not found' }), { status: 404 })
          : new Response(JSON.stringify(recordedRoutes('calgary-deerfoot-glenmore.v1')));
      },
    });
    expect(urls).toEqual(['http://127.0.0.1:3004/v2/routes', 'http://127.0.0.1:3004/v1/routes']);
    // The two recordings are the same route: once v1's one-step-early announcements are moved
    // to the maneuver they describe, every step says what v2 says.
    const v2 = recordedRoutes('calgary-deerfoot-glenmore.v2') as RouteResponseV2;
    expect(response.routes[0]?.steps.map((step) => step.spokenInstruction)).toEqual(
      v2.routes[0]?.steps.map((step, index) => (index === 0 ? undefined : step.spokenInstruction)),
    );
    expect(response.routes[0]?.steps[1]?.lanes).toBeUndefined();
  });

  it('moves each v1 announcement to the maneuver it describes', () => {
    const v1 = recordedRoutes('calgary-deerfoot-glenmore.v1') as RouteResponse;
    const normalized = routeResponseFromV1(v1);
    expect(normalized.routes[0]?.steps[0]?.spokenInstruction).toBeUndefined();
    expect(normalized.routes[0]?.steps[1]?.spokenInstruction).toBe(
      'Take exit 248 toward Glenmore Trail.',
    );
  });
});

describe('fetchRoutes against recorded route refusals', () => {
  const refusedRequest = {
    ...disconnectedProvinces.request,
    preferences: ROUTE_REQUEST.preferences,
  };

  it('sends a refused route once, origin metadata and all', async () => {
    const bodies: Record<string, unknown>[] = [];
    await expect(
      fetchRoutes(refusedRequest, {
        baseUrl: 'https://api.example.test',
        fetchImplementation: async (_input, init) => {
          bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          return new Response(disconnectedProvinces.body, {
            headers: { 'content-type': disconnectedProvinces.contentType },
            status: disconnectedProvinces.status,
          });
        },
        routesV2: true,
      }),
    ).rejects.toBeInstanceOf(NavOssApiError);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ originHeadingDegrees: 90 });
  });

  it('sends a contract rejection once more, without only the traffic declaration', async () => {
    const bodies: Record<string, unknown>[] = [];
    const contractRejection = JSON.stringify({
      code: 'invalid_request',
      detail: 'The request does not match the API contract.',
      requestId: 'req-1',
      status: 400,
      title: 'Invalid request',
    });
    await expect(
      fetchRoutes(refusedRequest, {
        baseUrl: 'https://api.example.test',
        fetchImplementation: async (_input, init) => {
          bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          return new Response(contractRejection, { status: 400 });
        },
        routesV2: true,
      }),
    ).rejects.toBeInstanceOf(NavOssApiError);
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toHaveProperty('trafficSources');
    expect(bodies[1]).not.toHaveProperty('trafficSources');
    expect(bodies[1]).toMatchObject({ originHeadingDegrees: 90 });
  });
});

describe('resolveApiBaseUrl', () => {
  it('uses the simulator API only for development', () => {
    expect(resolveApiBaseUrl(undefined, 'http://127.0.0.1:3001')).toBe('http://127.0.0.1:3001');
  });

  it('requires an explicit API URL for release builds', () => {
    expect(() => resolveApiBaseUrl(undefined)).toThrow(
      'This NavOSS build is missing its API configuration.',
    );
  });

  it('requires HTTPS for release builds', () => {
    expect(() => resolveApiBaseUrl('http://api.navoss.example/')).toThrow(
      'Release builds require an HTTPS NavOSS API URL.',
    );
  });

  it('normalizes a configured HTTPS API URL', () => {
    expect(resolveApiBaseUrl(' https://api.navoss.example/// ')).toBe('https://api.navoss.example');
  });
});

describe('buildSearchRequest', () => {
  it('includes the query and optional Calgary proximity', () => {
    const request = buildSearchRequest('Calgary Tower', {
      baseUrl: 'http://192.168.1.20:3000/',
      latitude: 51.0447,
      limit: 8,
      longitude: -114.0719,
    });

    expect(request).toEqual({
      latitude: 51.0447,
      limit: 8,
      longitude: -114.0719,
      q: 'Calgary Tower',
    });
  });

  it('omits an incomplete proximity pair', () => {
    const request = buildSearchRequest('library', {
      baseUrl: 'http://127.0.0.1:3000',
      latitude: 51.0447,
    });

    expect(request).toEqual({ q: 'library' });
  });

  it('requests expanded details only when explicitly enabled', () => {
    expect(buildSearchRequest('Coffee Shop', { includeDetails: true })).toEqual({
      includeDetails: true,
      q: 'Coffee Shop',
    });
    expect(buildSearchRequest('Coffee Shop')).toEqual({ q: 'Coffee Shop' });
  });

  it('requests distance ordering only when explicitly enabled', () => {
    expect(
      buildSearchRequest('restaurant', {
        latitude: 51.0447,
        longitude: -114.0719,
        sort: 'distance',
      }),
    ).toEqual({
      latitude: 51.0447,
      longitude: -114.0719,
      q: 'restaurant',
      sort: 'distance',
    });
  });

  it('includes explicit category intent without changing the visible query', () => {
    expect(
      buildSearchRequest('Groceries', {
        category: 'grocery',
        includeDetails: true,
      }),
    ).toEqual({ category: 'grocery', includeDetails: true, q: 'Groceries' });
  });
});

describe('searchPlaces', () => {
  it('posts search inputs in the request body', async () => {
    let capturedRequest: RequestInit | undefined;
    const response = await searchPlaces('Calgary Tower', {
      baseUrl: 'https://navoss-api.yassin.app/',
      fetchImplementation: (input, init) => {
        expect(input).toBe('https://navoss-api.yassin.app/v1/search');
        capturedRequest = init;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              degraded: false,
              results: [
                {
                  category: 'landmark',
                  center: { latitude: 51.0442999, longitude: -114.0631347 },
                  confidence: 1,
                  id: 'nominatim:calgary-tower',
                  label: 'Calgary Tower, Calgary, Alberta',
                  name: 'Calgary Tower',
                },
              ],
              source: {
                datasetVersion: 'alberta-2026-07-20',
                freshness: 'fresh',
                id: 'nominatim-self-hosted',
                updatedAt: '2026-07-20T12:00:00Z',
              },
            }),
            { headers: { 'content-type': 'application/json' }, status: 200 },
          ),
        );
      },
      latitude: 51.0447,
      limit: 8,
      longitude: -114.0719,
    });

    expect(capturedRequest).toMatchObject({
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    });
    expect(JSON.parse(String(capturedRequest?.body))).toEqual({
      latitude: 51.0447,
      limit: 8,
      longitude: -114.0719,
      q: 'Calgary Tower',
    });
    expect(response.results[0]?.name).toBe('Calgary Tower');
  });
});

describe('NavOssApiError', () => {
  it('retains the HTTP status without exposing response payloads', () => {
    const error = new NavOssApiError('Request failed.', 503);

    expect(error).toMatchObject({
      message: 'Request failed.',
      name: 'NavOssApiError',
      status: 503,
    });
  });
});

describe('reserveGooglePlaceQuery', () => {
  it('reserves one anonymous query grant without a request body', async () => {
    let capturedRequest: RequestInit | undefined;
    const response = await reserveGooglePlaceQuery({
      baseUrl: 'https://navoss-api.yassin.app/',
      fetchImplementation: (input, init) => {
        expect(input).toBe('https://navoss-api.yassin.app/v1/google-place-query-grants');
        capturedRequest = init;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              granted: true,
              limit: 8_000,
              period: '2026-07',
              remaining: 7_999,
              resetsAt: '2026-08-01T00:00:00.000Z',
            }),
            { headers: { 'content-type': 'application/json' }, status: 200 },
          ),
        );
      },
    });

    expect(capturedRequest).toEqual({ method: 'POST' });
    expect(response).toMatchObject({ granted: true, limit: 8_000, remaining: 7_999 });
  });
});

describe('submitContribution', () => {
  it('posts only bounded anonymous beta feedback', async () => {
    let capturedRequest: RequestInit | undefined;
    const response = await submitContribution(
      {
        createdAt: '2026-07-30T23:00:00.000Z',
        description: 'The entrance marker is on the wrong side.',
        draftId: 'draft-1',
        locationLabel: 'Downtown Kelowna',
        type: 'place-correction',
      },
      {
        baseUrl: 'https://navoss-api.yassin.app/',
        fetchImplementation: (input, init) => {
          expect(input).toBe('https://navoss-api.yassin.app/v1/contributions');
          capturedRequest = init;
          return Promise.resolve(
            new Response(
              JSON.stringify({
                acceptedAt: '2026-07-30T23:01:00.000Z',
                status: 'accepted',
                submissionId: 'fbe6f7cf-8176-499d-8f73-0fcf858d85f0',
              }),
              { headers: { 'content-type': 'application/json' }, status: 202 },
            ),
          );
        },
      },
    );

    expect(capturedRequest).toMatchObject({ method: 'POST' });
    expect(JSON.parse(String(capturedRequest?.body))).not.toHaveProperty('coordinate');
    expect(JSON.parse(String(capturedRequest?.body))).not.toHaveProperty('userId');
    expect(response.status).toBe('accepted');
  });

  it('gives up on a connection that never answers', async () => {
    vi.useFakeTimers();
    try {
      const { promise, reject } = Promise.withResolvers<Response>();
      const result = submitContribution(
        {
          createdAt: '2026-07-30T23:00:00.000Z',
          description: 'The entrance marker is on the wrong side.',
          draftId: 'draft-1',
          type: 'place-correction',
        },
        {
          baseUrl: 'https://navoss-api.yassin.app/',
          fetchImplementation: (_input, init) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new Error('aborted'));
            });
            return promise;
          },
        },
      );
      const failed = expect(result).rejects.toThrow('aborted');
      await vi.advanceTimersByTimeAsync(CONTRIBUTION_TIMEOUT_MS);
      await failed;
    } finally {
      vi.useRealTimers();
    }
  }, 1_000);
});

describe('fetchRoutes', () => {
  it('posts coordinates and validates the normalized response', async () => {
    let capturedRequest: RequestInit | undefined;
    const response = await fetchRoutes(
      {
        alternatives: 1,
        destination: { latitude: 51.13157, longitude: -114.01055 },
        origin: { latitude: 51.0447, longitude: -114.0719 },
        originHeadingDegrees: 25,
        originHorizontalAccuracyMeters: 8,
        preferences: {
          avoidFerries: false,
          avoidHighways: false,
          avoidTolls: false,
          avoidUnpaved: false,
        },
      },
      {
        baseUrl: 'http://127.0.0.1:3001/',
        fetchImplementation: async (input, init) => {
          expect(input).toBe('http://127.0.0.1:3001/v2/routes');
          capturedRequest = init;
          return new Response(
            JSON.stringify({
              degraded: true,
              generatedAt: '2026-07-15T12:00:00Z',
              routes: [
                {
                  distanceMeters: 19_660.564,
                  durationSeconds: 1_215.354,
                  geometry: [
                    [-114.071903, 51.044666],
                    [-114.01055, 51.13157],
                  ],
                  id: 'route-1',
                  label: 'fastest',
                  steps: [
                    {
                      distanceMeters: 57.692,
                      durationSeconds: 18.881,
                      geometry: [
                        [-114.071903, 51.044666],
                        [-114.072726, 51.044691],
                      ],
                      instruction: 'Drive west.',
                      maneuverType: 'depart',
                      roadName: '',
                    },
                  ],
                },
              ],
              source: {
                attribution: 'Routing by Valhalla using OpenStreetMap data',
                id: 'valhalla-development',
                mode: 'development',
                traffic: 'unavailable',
              },
            }),
            { headers: { 'content-type': 'application/json' }, status: 200 },
          );
        },
      },
    );

    expect(capturedRequest).toMatchObject({ method: 'POST' });
    expect(JSON.parse(String(capturedRequest?.body))).toMatchObject({
      originHeadingDegrees: 25,
      originHorizontalAccuracyMeters: 8,
    });
    expect(response.routes[0]?.durationSeconds).toBe(1_215.354);
  });

  it('retries once without origin metadata when an older /v1-only API rejects it', async () => {
    const bodies: Record<string, unknown>[] = [];
    const responsePayload = {
      degraded: true,
      generatedAt: '2026-07-15T12:00:00Z',
      routes: [
        {
          distanceMeters: 1_000,
          durationSeconds: 120,
          geometry: [
            [-114.08, 51.04],
            [-114.01, 51.13],
          ],
          id: 'route-1',
          label: 'fastest',
          steps: [
            {
              distanceMeters: 1_000,
              durationSeconds: 120,
              geometry: [
                [-114.08, 51.04],
                [-114.01, 51.13],
              ],
              instruction: 'Continue north.',
              maneuverType: 'continue',
              roadName: 'Test Road',
            },
          ],
        },
      ],
      source: {
        attribution: 'Routing by Valhalla using OpenStreetMap data',
        id: 'valhalla-development',
        mode: 'development',
        traffic: 'unavailable',
      },
    };

    await fetchRoutes(
      {
        alternatives: 1,
        destination: { latitude: 51.13, longitude: -114.01 },
        origin: { latitude: 51.04, longitude: -114.08 },
        originHeadingDegrees: 25,
        originHorizontalAccuracyMeters: 8,
        preferences: {
          avoidFerries: false,
          avoidHighways: false,
          avoidTolls: false,
          avoidUnpaved: false,
        },
      },
      {
        baseUrl: 'http://127.0.0.1:3001/',
        fetchImplementation: async (_input, init) => {
          bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          return bodies.length === 1
            ? new Response(JSON.stringify({ detail: 'Invalid request' }), { status: 400 })
            : new Response(JSON.stringify(responsePayload), { status: 200 });
        },
        routesV2: false,
      },
    );

    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toMatchObject({ originHeadingDegrees: 25 });
    expect(bodies[1]).not.toHaveProperty('originHeadingDegrees');
    expect(bodies[1]).not.toHaveProperty('originHorizontalAccuracyMeters');
  });

  it('reorders a raw-time-sorted /v1-only server payload to put the shorter route first within a shared displayed minute', async () => {
    const quickerRawRoute = {
      distanceMeters: 9_200,
      durationSeconds: 595,
      geometry: [
        [-114.08, 51.04],
        [-114.01, 51.13],
      ],
      id: 'route-quicker-raw',
      label: 'fastest' as const,
      steps: [
        {
          distanceMeters: 9_200,
          durationSeconds: 595,
          geometry: [
            [-114.08, 51.04],
            [-114.01, 51.13],
          ],
          instruction: 'Continue north.',
          maneuverType: 'continue',
          roadName: 'Test Road',
        },
      ],
    };
    const shorterDistanceRoute = {
      distanceMeters: 8_100,
      durationSeconds: 605,
      geometry: [
        [-114.08, 51.04],
        [-114.02, 51.12],
      ],
      id: 'route-shorter-distance',
      label: 'alternative' as const,
      steps: [
        {
          distanceMeters: 8_100,
          durationSeconds: 605,
          geometry: [
            [-114.08, 51.04],
            [-114.02, 51.12],
          ],
          instruction: 'Continue northeast.',
          maneuverType: 'continue',
          roadName: 'Other Road',
        },
      ],
    };

    const response = await fetchRoutes(
      {
        alternatives: 2,
        destination: { latitude: 51.13, longitude: -114.01 },
        origin: { latitude: 51.04, longitude: -114.08 },
        preferences: {
          avoidFerries: false,
          avoidHighways: false,
          avoidTolls: false,
          avoidUnpaved: false,
        },
      },
      {
        baseUrl: 'http://127.0.0.1:3001/',
        // The deployed server: no /v2/routes.
        fetchImplementation: (input) =>
          Promise.resolve(
            String(input).endsWith('/v2/routes')
              ? new Response('{"status":404,"title":"Not found"}', { status: 404 })
              : new Response(
                  JSON.stringify({
                    degraded: true,
                    generatedAt: '2026-07-15T12:00:00Z',
                    // Server orders by raw duration ascending: the quicker-raw route first even though
                    // both routes round to the same displayed minute.
                    routes: [quickerRawRoute, shorterDistanceRoute],
                    source: {
                      attribution: 'Routing by Valhalla using OpenStreetMap data',
                      id: 'valhalla-development',
                      mode: 'development',
                      traffic: 'unavailable',
                    },
                  }),
                  { headers: { 'content-type': 'application/json' }, status: 200 },
                ),
          ),
      },
    );

    expect(response.routes.map((route) => route.id)).toEqual([
      'route-shorter-distance',
      'route-quicker-raw',
    ]);
    // Precise durations, geometry, ids, and server-assigned labels are untouched by reordering.
    expect(response.routes[0]).toEqual(shorterDistanceRoute);
    expect(response.routes[1]).toEqual(quickerRawRoute);
  });

  it('keeps the faster-displayed-minute route first even when a /v1-only server lists it second', async () => {
    const slowerMinuteRoute = {
      distanceMeters: 5_000,
      durationSeconds: 650,
      geometry: [
        [-114.08, 51.04],
        [-114.01, 51.13],
      ],
      id: 'route-listed-first-slower-minute',
      label: 'alternative' as const,
      steps: [
        {
          distanceMeters: 5_000,
          durationSeconds: 650,
          geometry: [
            [-114.08, 51.04],
            [-114.01, 51.13],
          ],
          instruction: 'Continue north.',
          maneuverType: 'continue',
          roadName: 'Test Road',
        },
      ],
    };
    const fasterMinuteRoute = {
      distanceMeters: 20_000,
      durationSeconds: 550,
      geometry: [
        [-114.08, 51.04],
        [-113.9, 51.2],
      ],
      id: 'route-listed-second-faster-minute',
      label: 'fastest' as const,
      steps: [
        {
          distanceMeters: 20_000,
          durationSeconds: 550,
          geometry: [
            [-114.08, 51.04],
            [-113.9, 51.2],
          ],
          instruction: 'Continue on highway.',
          maneuverType: 'continue',
          roadName: 'Highway',
        },
      ],
    };

    const response = await fetchRoutes(
      {
        alternatives: 2,
        destination: { latitude: 51.13, longitude: -114.01 },
        origin: { latitude: 51.04, longitude: -114.08 },
        preferences: {
          avoidFerries: false,
          avoidHighways: false,
          avoidTolls: false,
          avoidUnpaved: false,
        },
      },
      {
        baseUrl: 'http://127.0.0.1:3001/',
        // The deployed server: no /v2/routes.
        fetchImplementation: (input) =>
          Promise.resolve(
            String(input).endsWith('/v2/routes')
              ? new Response('{"status":404,"title":"Not found"}', { status: 404 })
              : new Response(
                  JSON.stringify({
                    degraded: true,
                    generatedAt: '2026-07-15T12:00:00Z',
                    routes: [slowerMinuteRoute, fasterMinuteRoute],
                    source: {
                      attribution: 'Routing by Valhalla using OpenStreetMap data',
                      id: 'valhalla-development',
                      mode: 'development',
                      traffic: 'unavailable',
                    },
                  }),
                  { headers: { 'content-type': 'application/json' }, status: 200 },
                ),
          ),
      },
    );

    expect(response.routes.map((route) => route.id)).toEqual([
      'route-listed-second-faster-minute',
      'route-listed-first-slower-minute',
    ]);
    expect(response.routes[0]).toEqual(fasterMinuteRoute);
    expect(response.routes[1]).toEqual(slowerMinuteRoute);
  });
});

describe('fetchRoutes and its consumers keep the /v2/routes recommendation order', () => {
  it('keeps a recommended route ahead of a faster unobserved minor-road alternative, and labels each truthfully', async () => {
    // Recorded from the API: community traffic made the recommended route slower than an
    // unobserved alternative on minor roads, which the server labels fastest but keeps second.
    const response = await fetchRoutes(ROUTE_REQUEST, {
      baseUrl: 'http://127.0.0.1:3004',
      fetchImplementation: async () =>
        new Response(JSON.stringify(recordedRoutes('community-protected-order.v2'))),
    });
    expect(response.routes.map((route) => [route.id, route.label, route.durationSeconds])).toEqual([
      ['recommended', 'alternative', 200],
      ['unobserved-minor', 'fastest', 50],
    ]);
    const [recommended, minor] = response.routes;
    if (recommended === undefined || minor === undefined) throw new Error('two routes');
    // The first route is what the planner selects; VoiceOver never calls it the fastest, and
    // calls the faster one so, by its duration.
    expect(routeChoiceAccessibilityLabel(recommended)).toMatch(/^Route, 3 min, /);
    expect(routeChoiceAccessibilityLabel(minor)).toMatch(/^Fastest route, 1 min, /);
    // Traffic is credited, with when it was updated, only on the route it observed.
    expect(routeChoiceAccessibilityLabel(recommended)).toContain('traffic updated ');
    expect(routeChoiceAccessibilityLabel(minor)).not.toContain('traffic');
    expect(routeTrafficLabel(response.source, recommended)).toMatch(
      /^Traffic from opted-in NavOSS drivers · updated /,
    );
    expect(routeTrafficLabel(response.source, minor)).toBe('No live traffic on this route');
  });
});

describe('fetchSafetyCameras', () => {
  it('validates official camera locations and source freshness', async () => {
    const response = await fetchSafetyCameras({
      baseUrl: 'http://127.0.0.1:3001/',
      fetchImplementation: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              cameras: [
                {
                  community: 'BELTLINE',
                  coordinate: { latitude: 51.0412867, longitude: -114.0584045 },
                  direction: 'northbound',
                  enforcement: ['red-light', 'speed-on-green'],
                  id: 'calgary-isc:51.0412867:-114.0584045',
                  location: 'Macleod Trail and 12 Avenue S.E.',
                  quadrant: 'SE',
                  ward: 11,
                },
              ],
              source: {
                attribution: 'The City of Calgary',
                datasetId: 'dv2f-necx',
                datasetUrl:
                  'https://data.calgary.ca/Health-and-Safety/Intersection-Safety-Cameras/dv2f-necx',
                updateFrequency: 'monthly',
                updatedAt: '2026-07-01T08:33:43.000Z',
              },
            }),
            { headers: { 'content-type': 'application/json' }, status: 200 },
          ),
        ),
    });

    expect(response.cameras[0]?.direction).toBe('northbound');
    expect(response.source.updatedAt).toBe('2026-07-01T08:33:43.000Z');
  });
});

describe('fetchRoadEvents', () => {
  it('requests and validates source-qualified Calgary road events', async () => {
    const response = await fetchRoadEvents({
      baseUrl: 'http://127.0.0.1:3001/',
      fetchImplementation: (input) => {
        expect(input).toBe('http://127.0.0.1:3001/v1/events');
        return Promise.resolve(
          new Response(
            JSON.stringify({
              degraded: false,
              events: [
                {
                  confidence: 'official',
                  coordinate: { latitude: 51.167619, longitude: -114.146788 },
                  description: 'Eastbound right lane closure.',
                  endsAtLocal: '2026-09-30T15:00:00.000',
                  id: 'calgary-construction:test',
                  sourceId: 'calgary-construction-detours',
                  startsAtLocal: '2026-06-15T09:00:00.000',
                  timeZone: 'America/Edmonton',
                  title: 'Symons Valley Parkway and Kincora Gate NW',
                  type: 'construction',
                },
              ],
              generatedAt: '2026-07-30T20:32:00Z',
              sources: [
                {
                  attribution: 'The City of Calgary',
                  confidence: 'official',
                  datasetId: 'w8zq-79bq',
                  datasetUrl: 'https://data.calgary.ca/d/w8zq-79bq',
                  licenseUrl: 'https://data.calgary.ca/d/Open-Data-Terms/u45n-7awa',
                  sourceId: 'calgary-construction-detours',
                  updateFrequency: 'twice daily',
                  updatedAt: '2026-07-30T11:00:39Z',
                },
                {
                  attribution: 'The City of Calgary',
                  confidence: 'unverified',
                  datasetId: '4jah-h97u',
                  datasetUrl: 'https://data.calgary.ca/d/4jah-h97u',
                  licenseUrl: 'https://data.calgary.ca/d/Open-Data-Terms/u45n-7awa',
                  sourceId: 'calgary-current-incidents',
                  updateFrequency: '10 minutes',
                  updatedAt: '2026-07-30T20:31:01Z',
                },
              ],
              stale: false,
            }),
            { headers: { 'content-type': 'application/json' }, status: 200 },
          ),
        );
      },
    });

    expect(response.events[0]?.confidence).toBe('official');
    expect(response.stale).toBe(false);
  });
});

describe('fetchOfficialRoadEvents', () => {
  it('requests and validates a recorded provincial response', async () => {
    const response = await fetchOfficialRoadEvents({
      baseUrl: 'http://127.0.0.1:3001/',
      fetchImplementation: (input) => {
        expect(input).toBe('http://127.0.0.1:3001/v2/events?region=ontario');
        return Promise.resolve(
          new Response(JSON.stringify(ontarioRoadEvents.response), {
            headers: { 'content-type': 'application/json' },
            status: 200,
          }),
        );
      },
      region: 'ontario',
    });

    expect('sources' in response && response.sources.map((source) => source.status)).toEqual([
      'not-configured',
      'current',
    ]);
  });
});

describe('fetchOfficialSafetyCameras', () => {
  it('requests and validates direction-unknown Toronto red-light cameras', async () => {
    const response = await fetchOfficialSafetyCameras({
      baseUrl: 'http://127.0.0.1:3001/',
      fetchImplementation: (input) => {
        expect(input).toBe('http://127.0.0.1:3001/v2/cameras?region=toronto-on');
        return Promise.resolve(
          new Response(
            JSON.stringify({
              cameras: [
                {
                  coordinate: { latitude: 43.646383, longitude: -79.384099 },
                  enforcement: ['red-light'],
                  id: 'toronto-rlc:6098',
                  jurisdiction: 'City of Toronto',
                  location: 'University Ave And Wellington St W',
                  regionId: 'toronto-on',
                },
              ],
              generatedAt: '2026-07-27T12:00:00Z',
              source: {
                attribution: 'City of Toronto',
                datasetId: '9fcff3e1-3737-43cf-b410-05acd615e27b',
                datasetUrl: 'https://open.toronto.ca/dataset/red-light-cameras/',
                licenseUrl: 'https://open.toronto.ca/open-data-licence/',
                regionId: 'toronto-on',
                updateFrequency: 'daily',
                updatedAt: '2026-07-25T05:03:56.013Z',
              },
            }),
            { headers: { 'content-type': 'application/json' }, status: 200 },
          ),
        );
      },
      region: 'toronto-on',
    });

    expect(response.cameras[0]).not.toHaveProperty('direction');
    expect(response.cameras[0]?.enforcement).toEqual(['red-light']);
  });
});

describe('Kelowna regional context', () => {
  it('requests ordinary DriveBC traffic cameras separately from enforcement cameras', async () => {
    const response = await fetchTrafficCameras({
      baseUrl: 'https://navoss-api.yassin.app/',
      fetchImplementation: (input) => {
        expect(input).toBe('https://navoss-api.yassin.app/v2/traffic-cameras?region=kelowna-bc');
        return Promise.resolve(
          new Response(
            JSON.stringify({
              cameras: [
                {
                  cameraType: 'traffic',
                  caption: 'Highway 97 at Highway 33, looking north.',
                  coordinate: { latitude: 49.889277, longitude: -119.421082 },
                  enforcement: false,
                  highway: '97',
                  id: 'drivebc-highwaycam:127',
                  imageUrl: 'https://images.drivebc.ca/bchighwaycam/pub/cameras/127.jpg',
                  name: 'Kelowna - N',
                  orientation: 'N',
                  pageUrl: 'https://images.drivebc.ca/bchighwaycam/pub/html/www/127.html',
                  regionId: 'kelowna-bc',
                  thumbnailUrl: 'https://images.drivebc.ca/bchighwaycam/pub/cameras/tn/127.jpg',
                },
              ],
              degraded: false,
              generatedAt: '2026-07-30T23:00:00.000Z',
              source: {
                attribution:
                  'Contains information licensed under the Open Government Licence – British Columbia.',
                catalogueUrl:
                  'https://catalogue.data.gov.bc.ca/dataset/6b39a910-6c77-476f-ac96-7b4f18849b1c',
                dataUrl:
                  'https://catalogue.data.gov.bc.ca/dataset/6b39a910-6c77-476f-ac96-7b4f18849b1c/resource/a9d52d85-8402-4ce7-b2ac-a2779837c48a/download/webcams.csv',
                datasetId: '6b39a910-6c77-476f-ac96-7b4f18849b1c',
                licenseUrl:
                  'https://www2.gov.bc.ca/gov/content?id=A519A56BC2BF44E4A008B33FCF527F61',
                regionId: 'kelowna-bc',
                resourceId: 'a9d52d85-8402-4ce7-b2ac-a2779837c48a',
                sourceId: 'drivebc-highwaycams',
                updateFrequency: 'monthly',
              },
              stale: false,
            }),
            { headers: { 'content-type': 'application/json' } },
          ),
        );
      },
      region: 'kelowna-bc',
    });

    expect(response.cameras[0]?.enforcement).toBe(false);
  });

  it('requests fixed public RCMP facilities without live police data', async () => {
    const response = await fetchSafetyFacilities({
      baseUrl: 'https://navoss-api.yassin.app/',
      fetchImplementation: (input) => {
        expect(input).toBe('https://navoss-api.yassin.app/v2/safety-facilities?region=kelowna-bc');
        return Promise.resolve(
          new Response(
            JSON.stringify({
              facilities: [
                {
                  address: '1190 Richter St',
                  coordinate: { latitude: 49.89385756349143, longitude: -119.48887718651372 },
                  id: 'kelowna-rcmp:main-detachment',
                  kind: 'facility',
                  name: 'Main Detachment',
                  pageUrl: 'https://rcmp.ca/en/bc/kelowna/contact',
                  phone: '250-762-3300',
                  regionId: 'kelowna-bc',
                  type: 'police-station',
                },
                {
                  address: '115 McIntosh Rd',
                  coordinate: { latitude: 49.891982880689184, longitude: -119.38777082090141 },
                  id: 'kelowna-rcmp:rutland-community-police-office',
                  kind: 'facility',
                  name: 'Rutland Community Police Office',
                  pageUrl: 'https://rcmp.ca/en/bc/kelowna/contact',
                  phone: '250-765-6355',
                  regionId: 'kelowna-bc',
                  type: 'police-station',
                },
              ],
              generatedAt: '2026-07-30T23:00:00.000Z',
              source: {
                attribution: 'Royal Canadian Mounted Police',
                dateModified: '2024-12-19',
                regionId: 'kelowna-bc',
                sourceId: 'kelowna-rcmp-public-facilities',
                sourceUrl: 'https://rcmp.ca/en/bc/kelowna/contact',
              },
            }),
            { headers: { 'content-type': 'application/json' } },
          ),
        );
      },
      region: 'kelowna-bc',
    });

    expect(response.facilities).toHaveLength(2);
    expect(response.facilities[0]?.kind).toBe('facility');
  });
});
