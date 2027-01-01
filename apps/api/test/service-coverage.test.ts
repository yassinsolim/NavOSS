import {
  AppConfigResponseSchema,
  createServiceCoverage,
  LegacyAppConfigResponseSchema,
  ProblemDetailsSchema,
  ReadinessResponseSchema,
  registeredServiceAreas,
} from '@navoss/contracts';
import type { RouteAlternative } from '@navoss/contracts';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../src/app.js';
import { createCoverageReadiness } from '../src/coverage-readiness.js';
import { createFixtureSearchProvider } from '../src/search-provider.js';
import { serviceCoverageFromEnvironment } from '../src/service-coverage.js';
import locate from './fixtures/coverage-readiness/valhalla-locate-toronto-sample.json' with { type: 'json' };
import reverse from './fixtures/coverage-readiness/nominatim-reverse-toronto-sample.json' with { type: 'json' };

const FIXED_DATE = new Date('2026-11-15T12:00:00Z');
const CALGARY = { latitude: 51.04427, longitude: -114.06309 };
const VANCOUVER = { latitude: 49.2827, longitude: -123.1207 };
const TORONTO = { latitude: 43.6532, longitude: -79.3832 };
const OTTAWA = { latitude: 45.4236, longitude: -75.7009 };
const MONTREAL = { latitude: 45.5019, longitude: -73.5674 };
const ST_JOHNS = { latitude: 47.5615, longitude: -52.7126 };
const IQALUIT = { latitude: 63.7467, longitude: -68.517 };
const WESTERN_ONTARIO = createServiceCoverage(['alberta', 'british-columbia', 'ontario']);
const CANADA = createServiceCoverage(registeredServiceAreas('CA').map(({ id }) => id));

const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

// A structurally valid route; these tests check eligibility, not routing.
const routeResult: RouteAlternative[] = [
  {
    distanceMeters: 1000,
    durationSeconds: 60,
    geometry: [
      [-79.3832, 43.6532],
      [-79.3832, 43.6622],
    ],
    id: 'route-0',
    label: 'fastest',
    steps: [
      {
        distanceMeters: 1000,
        durationSeconds: 60,
        geometry: [
          [-79.3832, 43.6532],
          [-79.3832, 43.6622],
        ],
        instruction: 'Drive north.',
        maneuverType: 'depart',
        roadName: 'Bay Street',
      },
    ],
  },
];
function routeProvider() {
  const route = vi.fn(() => Promise.resolve(routeResult));
  return { getEnrichedRoutes: route, getRoutes: route, route };
}

const names = (areas: readonly { displayName: string }[]) =>
  areas.map(({ displayName }) => displayName);
const areasOf = (...ids: string[]) => registeredServiceAreas().filter(({ id }) => ids.includes(id));

async function createApp(options: Parameters<typeof buildApp>[0] = {}) {
  const app = await buildApp({
    clock: () => FIXED_DATE,
    coveragePublication: { minRefreshMs: 0, startupMs: 0 },
    coverageReadiness: null,
    searchProvider: createFixtureSearchProvider([]),
    ...options,
  });
  apps.push(app);
  return app;
}

describe('NAVOSS_SERVICE_AREAS', () => {
  it('declares the deployed Alberta+BC coverage when unset', () => {
    expect(serviceCoverageFromEnvironment({}).id).toBe('alberta-british-columbia');
    expect(
      serviceCoverageFromEnvironment({
        NOMINATIM_DATASET_VERSION: 'alberta-british-columbia-geofabrik-2026-07-30',
        NOMINATIM_URL: 'http://nominatim:8080/',
      }).displayName,
    ).toBe('Alberta and British Columbia');
  });

  it.each([
    [{ NAVOSS_SERVICE_AREAS: '' }, /not in the province registry/],
    [{ NAVOSS_SERVICE_AREAS: 'alberta,saskatchewan,mars' }, /mars is not in the province registry/],
    [{ NAVOSS_SERVICE_AREAS: 'ontario,ontario' }, /declared twice/],
    [{ NOMINATIM_URL: 'http://nominatim:8080/' }, /NOMINATIM_DATASET_VERSION must be/],
    [
      {
        NAVOSS_SERVICE_AREAS: 'alberta,british-columbia,ontario',
        NOMINATIM_DATASET_VERSION: 'alberta-british-columbia-geofabrik-2026-07-30',
        NOMINATIM_URL: 'http://nominatim:8080/',
      },
      /does not include ontario/,
    ],
    [
      {
        NAVOSS_SERVICE_AREAS: 'british-columbia',
        NOMINATIM_DATASET_VERSION: 'alberta-geofabrik-2026-07-30',
        NOMINATIM_URL: 'http://nominatim:8080/',
      },
      /does not include british-columbia/,
    ],
    // An id inside another id is a different place.
    ...[
      ['mexico', 'new-mexico'],
      ['virginia', 'west-virginia'],
      ['california', 'baja-california'],
      // One unknown name makes the whole version unknown.
      ['texas', 'texas-atlantis'],
      ['texas', 'canada'],
      ['north-america', 'canada-united-states'],
    ].map(([areas, dataset]): [Record<string, string>, RegExp] => [
      {
        NAVOSS_SERVICE_AREAS: String(areas),
        NOMINATIM_DATASET_VERSION: `${String(dataset)}-geofabrik-2026-12-20`,
        NOMINATIM_URL: 'http://nominatim:8080/',
      },
      /does not include/,
    ]),
  ])('refuses to start with %j', (environment, message) => {
    expect(() => serviceCoverageFromEnvironment(environment)).toThrow(message);
  });

  it('accepts a search index imported with every declared province', () => {
    expect(
      serviceCoverageFromEnvironment({
        NAVOSS_SERVICE_AREAS: 'ontario,alberta,british-columbia',
        NOMINATIM_DATASET_VERSION: 'alberta-british-columbia-ontario-geofabrik-2026-11-14',
        NOMINATIM_URL: 'http://nominatim:8080/',
      }).id,
    ).toBe('alberta-british-columbia-ontario');
    // Fewer provinces than the index holds is safe: results outside them are dropped.
    expect(
      serviceCoverageFromEnvironment({
        NOMINATIM_DATASET_VERSION: 'canada-geofabrik-2026-11-14',
        NOMINATIM_URL: 'http://nominatim:8080/',
      }).id,
    ).toBe('alberta-british-columbia');
    expect(
      serviceCoverageFromEnvironment({
        NAVOSS_SERVICE_AREAS: 'canada',
        NOMINATIM_DATASET_VERSION: 'canada-geofabrik-2026-11-14',
        NOMINATIM_URL: 'http://nominatim:8080/',
      }).displayName,
    ).toBe('Canada');
  });
});

describe('the North America declaration', () => {
  it.each([
    ['north-america', 'north-america', 'north-america'],
    ['north-america', 'canada-united-states-mexico', 'north-america'],
    ['canada,united-states', 'canada-united-states', 'canada-united-states'],
    ['canada,washington,oregon', 'canada-oregon-washington', 'canada-oregon-washington'],
    ['west-virginia,new-mexico', 'new-mexico-west-virginia', 'new-mexico-west-virginia'],
  ])('declares %s over a %s index', (areas, dataset, id) => {
    expect(
      serviceCoverageFromEnvironment({
        NAVOSS_SERVICE_AREAS: areas,
        NOMINATIM_DATASET_VERSION: `${dataset}-geofabrik-2026-12-20`,
        NOMINATIM_URL: 'http://nominatim:8080/',
      }).id,
    ).toBe(id);
  });

  it('publishes every country and its boundary source while /v1/config stays Calgary', async () => {
    const coverage = serviceCoverageFromEnvironment({ NAVOSS_SERVICE_AREAS: 'north-america' });
    const app = await createApp({ coverage });
    const western = await createApp();
    const config = AppConfigResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/v2/config' })).json(),
    );
    expect(config.coverage).toMatchObject({
      displayName: 'Canada, the United States and Mexico',
      id: 'north-america',
    });
    expect(config.coverage.serviceAreas).toHaveLength(96);
    expect(config.coverage.boundarySources).toHaveLength(3);
    expect(config.coverage.boundarySource).toEqual(config.coverage.boundarySources?.[0]);
    expect(config.attribution.map(({ label }) => label)).toEqual(
      expect.arrayContaining([
        'INEGI (Mexican state coverage boundaries)',
        'U.S. Census Bureau (state coverage boundaries)',
      ]),
    );
    // Continental coverage adds no regional data: every overlay names its one Canadian province.
    expect(new Set(config.coverage.overlays.map(({ serviceAreaId }) => serviceAreaId))).toEqual(
      new Set(['alberta', 'british-columbia', 'ontario']),
    );
    const legacy = await Promise.all(
      [app, western].map(async (server) => (await server.inject({ url: '/v1/config' })).body),
    );
    expect(legacy[0]).toBe(legacy[1]);
  });

  it('declares no overlay and no Canadian boundary source for an American server', async () => {
    const app = await createApp({ coverage: createServiceCoverage(['new-york', 'new-jersey']) });
    const { attribution, coverage } = AppConfigResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/v2/config' })).json(),
    );
    expect(coverage.overlays).toEqual([]);
    expect(coverage.boundarySource.attribution).toContain('Census');
    expect(coverage).not.toHaveProperty('boundarySources');
    expect(attribution.some(({ label }) => label.includes('Statistics Canada'))).toBe(false);
  });

  it('asks about a bounded number of areas at once and still asks about all of them', async () => {
    const coverage = serviceCoverageFromEnvironment({ NAVOSS_SERVICE_AREAS: 'north-america' });
    let active = 0;
    let peak = 0;
    let asked = 0;
    const readiness = createCoverageReadiness(coverage, {
      fetchImplementation: async () => {
        active += 1;
        asked += 1;
        const isFortieth = asked === 40;
        peak = Math.max(peak, active);
        await Promise.resolve();
        active -= 1;
        return Response.json([{ edges: isFortieth ? [] : [{}] }]);
      },
      locateUrl: 'http://valhalla:8002/locate',
    });
    await expect(readiness.missingAreas()).resolves.toHaveLength(1);
    expect(asked).toBe(96);
    expect(peak).toBeLessThanOrEqual(16);
  });
});

describe('declared coverage in the configuration', () => {
  it('keeps /v2/config at Alberta+BC unless more is declared, and /v1/config strictly v1', async () => {
    const western = await createApp();
    const withOntario = await createApp({ coverage: WESTERN_ONTARIO });
    const canada = await createApp({ coverage: CANADA });

    const v2 = AppConfigResponseSchema.parse(
      (await western.inject({ method: 'GET', url: '/v2/config' })).json(),
    );
    expect(v2.coverage.id).toBe('alberta-british-columbia');
    expect(v2.coverage.serviceAreas.map(({ id }) => id)).toEqual(['alberta', 'british-columbia']);
    expect(v2.coverage.overlays.map(({ id }) => id)).toEqual([
      'calgary-ab',
      'kelowna-bc',
      'alberta-road-events',
      'british-columbia-road-events',
    ]);

    const v2Ontario = AppConfigResponseSchema.parse(
      (await withOntario.inject({ method: 'GET', url: '/v2/config' })).json(),
    );
    expect(v2Ontario.coverage.displayName).toBe('Alberta, British Columbia and Ontario');
    expect(v2Ontario.coverage.serviceAreas.map(({ id }) => id)).toEqual([
      'alberta',
      'british-columbia',
      'ontario',
    ]);
    // The first two areas are byte-for-byte what the Alberta+BC server sends.
    expect(v2Ontario.coverage.serviceAreas.slice(0, 2)).toEqual(v2.coverage.serviceAreas);

    const v2Canada = AppConfigResponseSchema.parse(
      (await canada.inject({ method: 'GET', url: '/v2/config' })).json(),
    );
    expect(v2Canada.coverage).toMatchObject({ displayName: 'Canada', id: 'canada' });
    expect(v2Canada.coverage.serviceAreas).toHaveLength(13);

    const legacy = await Promise.all(
      [western, withOntario, canada].map(async (app) =>
        (await app.inject({ method: 'GET', url: '/v1/config' })).json<unknown>(),
      ),
    );
    for (const payload of legacy) {
      const parsed = LegacyAppConfigResponseSchema.parse(payload);
      expect(parsed.coverage).toMatchObject({ displayName: 'Calgary, Alberta', id: 'calgary-ab' });
      expect(parsed.endpoints.routes).toBe('/v1/routes');
      expect(payload).toEqual(legacy[0]);
    }
  });

  it('only searches and routes in Ontario when Ontario is declared', async () => {
    const western = await createApp({ routeProvider: routeProvider() });
    const ontarioProvider = routeProvider();
    const withOntario = await createApp({
      coverage: WESTERN_ONTARIO,
      routeProvider: ontarioProvider,
    });
    const trip = { destination: OTTAWA, origin: TORONTO };

    const refused = await western.inject({ method: 'POST', payload: trip, url: '/v2/routes' });
    expect(refused.statusCode).toBe(400);
    expect(ProblemDetailsSchema.parse(refused.json()).detail).toBe(
      'Driving route origins, waypoints and destinations must be within Alberta and British Columbia.',
    );
    const nearby = { category: 'cafe', q: 'cafe', ...TORONTO };
    expect(
      (await western.inject({ method: 'POST', payload: nearby, url: '/v1/search' })).statusCode,
    ).toBe(400);

    for (const version of ['v1', 'v2']) {
      const response = await withOntario.inject({
        method: 'POST',
        payload: trip,
        url: `/${version}/routes`,
      });
      expect(response.statusCode, version).toBe(200);
    }
    expect(ontarioProvider.route).toHaveBeenCalledTimes(2);
    expect(
      (await withOntario.inject({ method: 'POST', payload: nearby, url: '/v1/search' })).statusCode,
    ).toBe(200);
    const montreal = await withOntario.inject({
      method: 'POST',
      payload: { destination: MONTREAL, origin: TORONTO },
      url: '/v2/routes',
    });
    expect(ProblemDetailsSchema.parse(montreal.json()).title).toBe('Route outside coverage');
  });

  it('says no road connects provinces the declared coverage cannot join', async () => {
    const provider = routeProvider();
    const app = await createApp({ coverage: WESTERN_ONTARIO, routeProvider: provider });
    for (const payload of [
      { destination: TORONTO, origin: VANCOUVER },
      { destination: CALGARY, origin: TORONTO },
      { destination: VANCOUVER, origin: CALGARY, waypoints: [TORONTO] },
    ]) {
      const response = await app.inject({ method: 'POST', payload, url: '/v2/routes' });
      expect(response.statusCode).toBe(400);
      const problem = ProblemDetailsSchema.parse(response.json());
      expect(problem.title).toBe('No route between these areas');
      expect(problem.detail).toMatch(
        /^NavOSS can't plan a drive between (British Columbia and Ontario|Ontario and Alberta|Alberta and Ontario): no road it covers connects them\.$/u,
      );
    }
    expect(provider.route).not.toHaveBeenCalled();

    const canadaProvider = routeProvider();
    const canada = await createApp({ coverage: CANADA, routeProvider: canadaProvider });
    const crossCountry = await canada.inject({
      method: 'POST',
      payload: { destination: ST_JOHNS, origin: VANCOUVER },
      url: '/v2/routes',
    });
    expect(crossCountry.statusCode).toBe(200);
    const nunavut = await canada.inject({
      method: 'POST',
      payload: { destination: IQALUIT, origin: MONTREAL },
      url: '/v2/routes',
    });
    expect(ProblemDetailsSchema.parse(nunavut.json()).detail).toBe(
      "NavOSS can't plan a drive between Quebec and Nunavut: no road it covers connects them.",
    );
    expect(canadaProvider.route).toHaveBeenCalledTimes(1);
  });
});

describe('per-province readiness', () => {
  function recordedFetch(options: { iso?: string; locateStatus?: number } = {}) {
    return vi.fn<typeof fetch>((input, init) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (url.endsWith('/locate')) {
        const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
          locations: { lat: number }[];
        };
        const answer =
          body.locations[0]?.lat === 43.6525 ? locate.torontoCityHall : locate.calgaryOutsideGraph;
        return Promise.resolve(
          new Response(JSON.stringify([answer]), { status: options.locateStatus ?? 200 }),
        );
      }
      const lat = new URL(url).searchParams.get('lat');
      const answer = structuredClone(
        lat === '43.6525' ? reverse.torontoCityHall : reverse.calgaryOutsideIndex,
      );
      if (options.iso !== undefined) {
        (answer.address as Record<string, string>)['ISO3166-2-lvl4'] = options.iso;
      }
      return Promise.resolve(new Response(JSON.stringify(answer), { status: 200 }));
    });
  }
  const endpoints = {
    locateUrl: 'http://valhalla:8002/locate',
    nominatimUrl: 'http://nominatim:8080/',
  };

  it('names the declared provinces whose recorded data does not answer', async () => {
    const fetchImplementation = recordedFetch();
    const readiness = createCoverageReadiness(WESTERN_ONTARIO, {
      ...endpoints,
      fetchImplementation: fetchImplementation,
    });
    // The recorded graph and index are a Toronto sample: Ontario answers, Alberta and BC do not.
    expect(names(await readiness.missingAreas())).toEqual(['Alberta', 'British Columbia']);
    expect(
      names(
        await createCoverageReadiness(createServiceCoverage(['ontario']), {
          ...endpoints,
          fetchImplementation: fetchImplementation,
        }).missingAreas(),
      ),
    ).toEqual([]);
  });

  it.each([
    ['the search index places the probe in another province', { iso: 'CA-QC' }],
    ['the graph does not answer', { locateStatus: 503 }],
  ])('treats Ontario as missing when %s', async (_, options) => {
    const readiness = createCoverageReadiness(createServiceCoverage(['ontario']), {
      ...endpoints,
      fetchImplementation: recordedFetch(options),
    });
    expect(names(await readiness.missingAreas())).toEqual(['Ontario']);
  });

  it('fails /ready when a declared province has no data, without leaking anything else', async () => {
    const app = await createApp({
      coverage: WESTERN_ONTARIO,
      coverageReadiness: { missingAreas: () => Promise.resolve(areasOf('ontario')) },
    });
    const response = await app.inject({ method: 'GET', url: '/ready' });
    expect(response.statusCode).toBe(503);
    expect(ReadinessResponseSchema.parse(response.json()).checks.coverage).toEqual({
      detail: 'Routing or search data do not answer for Ontario.',
      status: 'not_ready',
    });
    const ready = await createApp({
      coverage: WESTERN_ONTARIO,
      coverageReadiness: { missingAreas: () => Promise.resolve([]) },
    });
    const readyResponse = await ready.inject({ method: 'GET', url: '/ready' });
    expect(readyResponse.statusCode).toBe(200);
    expect(ReadinessResponseSchema.parse(readyResponse.json()).checks.coverage?.detail).toBe(
      'Routing and search data answer for Alberta, British Columbia and Ontario.',
    );
  });
});

describe('published coverage', () => {
  // Data for the provinces in `answering` answers the readiness probes; the rest does not.
  function readinessOver(answering: Set<string>, declared = WESTERN_ONTARIO) {
    const missingAreas = vi.fn(() =>
      Promise.resolve(declared.areas.filter(({ id }) => !answering.has(id))),
    );
    return { missingAreas };
  }
  const quick = { intervalMs: 60_000, minRefreshMs: 0, retryMs: 1, startupMs: 5 };
  const torontoRoute = { destination: OTTAWA, origin: TORONTO };

  async function publishedIds(app: FastifyInstance) {
    const response = await app.inject({ method: 'GET', url: '/v2/config' });
    expect(response.statusCode).toBe(200);
    return AppConfigResponseSchema.parse(response.json()).coverage.serviceAreas.map(({ id }) => id);
  }

  it('publishes only the declared provinces whose data answered', async () => {
    const provider = routeProvider();
    const app = await createApp({
      coverage: WESTERN_ONTARIO,
      coveragePublication: quick,
      coverageReadiness: readinessOver(new Set(['alberta', 'british-columbia'])),
      routeProvider: provider,
    });

    expect(await publishedIds(app)).toEqual(['alberta', 'british-columbia']);
    const config = AppConfigResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/v2/config' })).json(),
    );
    expect(config.coverage.displayName).toBe('Alberta and British Columbia');
    const toronto = await app.inject({ method: 'POST', payload: torontoRoute, url: '/v2/routes' });
    expect(toronto.statusCode).toBe(400);
    expect(ProblemDetailsSchema.parse(toronto.json()).title).toBe('Route outside coverage');
    expect(provider.route).not.toHaveBeenCalled();
    const calgary = await app.inject({
      method: 'POST',
      payload: { destination: VANCOUVER, origin: CALGARY },
      url: '/v2/routes',
    });
    expect(calgary.statusCode).toBe(200);
    const ready = await app.inject({ method: 'GET', url: '/ready' });
    expect(ready.statusCode).toBe(503);
    expect(ReadinessResponseSchema.parse(ready.json()).checks.coverage?.detail).toBe(
      'Routing or search data do not answer for Ontario.',
    );
  });

  it('answers 503 while no province has answered, and serves as soon as the data answers', async () => {
    const answering = new Set<string>();
    const readiness = readinessOver(answering);
    const app = await createApp({
      coverage: WESTERN_ONTARIO,
      coveragePublication: { ...quick, intervalMs: 3_600_000 },
      coverageReadiness: readiness,
      routeProvider: routeProvider(),
    });
    const legacy = await createApp({ coverageReadiness: null });

    const gated = [
      app.inject({ method: 'GET', url: '/v2/config' }),
      app.inject({ method: 'POST', payload: { limit: 3, q: 'Calgary Tower' }, url: '/v1/search' }),
      ...['/v1/routes', '/v2/routes'].map((url) =>
        app.inject({ method: 'POST', payload: { destination: VANCOUVER, origin: CALGARY }, url }),
      ),
    ];
    for (const response of await Promise.all(gated)) {
      expect(response.statusCode, response.body).toBe(503);
      expect(ProblemDetailsSchema.parse(response.json()).code).toBe('service_unavailable');
    }
    // Build 70's strict v1 configuration never depends on it.
    const v1 = await app.inject({ method: 'GET', url: '/v1/config' });
    expect(v1.statusCode).toBe(200);
    expect(v1.body).toBe((await legacy.inject({ method: 'GET', url: '/v1/config' })).body);
    expect(LegacyAppConfigResponseSchema.safeParse(v1.json()).success).toBe(true);

    // The dependency is back: the next request checks again and is served, no background wait.
    answering.add('alberta').add('british-columbia').add('ontario');
    expect(await publishedIds(app)).toEqual(['alberta', 'british-columbia', 'ontario']);
    expect(
      (await app.inject({ method: 'POST', payload: torontoRoute, url: '/v2/routes' })).statusCode,
    ).toBe(200);
  });

  it('adds a province when its data answers later and never removes one', async () => {
    const answering = new Set(['alberta', 'british-columbia']);
    const app = await createApp({
      coverage: WESTERN_ONTARIO,
      coveragePublication: { ...quick, intervalMs: 10 },
      coverageReadiness: readinessOver(answering),
    });
    expect(await publishedIds(app)).toEqual(['alberta', 'british-columbia']);

    answering.add('ontario');
    await vi.waitFor(async () => {
      expect(await publishedIds(app)).toEqual(['alberta', 'british-columbia', 'ontario']);
    });
    // A later hiccup fails /ready but does not shrink what phones were told.
    answering.clear();
    expect((await app.inject({ method: 'GET', url: '/ready' })).statusCode).toBe(503);
    expect(await publishedIds(app)).toEqual(['alberta', 'british-columbia', 'ontario']);
  });

  it('waits at startup for data that answers within the startup window', async () => {
    const answering = new Set<string>();
    const readiness = readinessOver(answering);
    readiness.missingAreas.mockImplementation(() => {
      // The dependencies come up on the third startup check.
      if (readiness.missingAreas.mock.calls.length >= 3) {
        answering.add('alberta').add('british-columbia').add('ontario');
      }
      return Promise.resolve(WESTERN_ONTARIO.areas.filter(({ id }) => !answering.has(id)));
    });
    const app = await createApp({
      coverage: WESTERN_ONTARIO,
      coveragePublication: { ...quick, startupMs: 5_000 },
      coverageReadiness: readiness,
    });
    await app.ready();
    expect(readiness.missingAreas).toHaveBeenCalledTimes(3);
    expect(await publishedIds(app)).toEqual(['alberta', 'british-columbia', 'ontario']);
  });
});
