import fastifySwagger from '@fastify/swagger';
import {
  AppConfigResponseSchema,
  LegacyAppConfigResponseSchema,
  ContributionSubmissionRequestSchema,
  ContributionSubmissionResponseSchema,
  GooglePlaceQueryGrantResponseSchema,
  HealthResponseSchema,
  OfficialRoadEventQuerySchema,
  OfficialRoadEventResponseSchema,
  OfficialSafetyCameraQuerySchema,
  OfficialSafetyCameraResponseSchema,
  ProblemDetailsSchema,
  ReadinessResponseSchema,
  RoadEventResponseSchema,
  SafetyFacilityQuerySchema,
  SafetyFacilityResponseSchema,
  RouteRequestSchema,
  RouteRequestV2Schema,
  RouteResponseSchema,
  RouteResponseV2Schema,
  SafetyCameraResponseSchema,
  SearchQuerySchema,
  SearchResponseSchema,
  TrafficCameraQuerySchema,
  TrafficCameraResponseSchema,
  type ReadinessResponse,
  type RouteAlternativeV2,
  type ServiceCoverage,
} from '@navoss/contracts';
import Fastify, {
  LogController,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';

import {
  CALGARY_SEARCH_FIXTURES,
  createAppConfig,
  createLegacyAppConfig,
  type SearchFixture,
} from './fixtures.js';
import {
  createConfiguredCalgaryTravelTimesService,
  type CalgaryTravelTimesService,
} from './calgary-travel-times/service.js';
import {
  createConfiguredCommunityReportService,
  type CommunityReportService,
} from './community-reports.js';
import { registerCommunityRoutes } from './community-routes.js';
import {
  createCoveragePublication,
  createStaticCoveragePublication,
  publishedCoverageView,
  type CoveragePublicationOptions,
} from './coverage-publication.js';
import { createConfiguredCoverageReadiness, type CoverageReadiness } from './coverage-readiness.js';
import {
  ContributionProviderError,
  createConfiguredContributionProvider,
  type ContributionProvider,
} from './contribution-provider.js';
import {
  createContributionRateLimiter,
  type ContributionRateLimiter,
} from './contribution-rate-limiter.js';
import { createConfiguredDatabaseReadiness, type DatabaseReadiness } from './database-readiness.js';
import {
  createConfiguredGooglePlaceQueryBudget,
  type GooglePlaceQueryBudget,
} from './google-place-query-budget.js';
import {
  CalgaryRoadEventProviderError,
  createCalgaryRoadEventProvider,
  type CalgaryRoadEventProvider,
} from './calgary-road-event-provider.js';
import {
  createDriveBcRoadEventProvider,
  DriveBcRoadEventProviderError,
  type DriveBcRoadEventProvider,
} from './drivebc-road-event-provider.js';
import {
  createDefaultProvincialRoadEventFeeds,
  createProvincialRoadEventService,
  ProvincialRoadEventsUnavailableError,
  roadEventKeysFromEnvironment,
  type ProvincialRoadEventService,
} from './provincial-road-events.js';
import {
  createDriveBcTrafficCameraProvider,
  DriveBcTrafficCameraProviderError,
  type DriveBcTrafficCameraProvider,
} from './drivebc-traffic-camera-provider.js';
import {
  createKelownaSafetyFacilityProvider,
  KelownaSafetyFacilityProviderError,
  type KelownaSafetyFacilityProvider,
} from './kelowna-safety-facility-provider.js';
import { createProblem } from './problem.js';
import { registerOfflineBundleManifest } from './offline-bundle-manifest.js';
import {
  createConfiguredRouteProvider,
  RouteNotFoundError,
  RouteTooLongError,
  RouteProviderError,
  type RouteProvider,
} from './route-provider.js';
import { routeResponseSerializerCompiler } from './route-response-serializer.js';
import { createClosureRouting } from './route-closures/index.js';
import {
  createDevelopmentSearchProvider,
  createProductionSearchProvider,
  type SearchProvider,
} from './search-provider.js';
import { serviceCoverageFromEnvironment } from './service-coverage.js';
import {
  CameraProviderError,
  createCalgarySafetyCameraProvider,
  type SafetyCameraProvider,
} from './safety-camera-provider.js';
import { registerTrafficRoutes } from './traffic/routes.js';
import {
  createConfiguredTrafficService,
  type COMMUNITY_TRAFFIC_SOURCE,
  type TrafficMaintenanceFailure,
  type TrafficService,
} from './traffic/service.js';
import {
  createTorontoSafetyCameraProvider,
  TorontoCameraProviderError,
  type TorontoSafetyCameraProvider,
} from './toronto-safety-camera-provider.js';

const SERVICE_VERSION = '0.0.0';
// An excluded point names the carriageway in its direction of travel only.
const AVOID_HEADING_TOLERANCE_DEGREES = 30;

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}
export interface RouteEnrichmentResult {
  routes: RouteAlternativeV2[];
  trafficSource?: typeof COMMUNITY_TRAFFIC_SOURCE;
}

export interface BuildAppOptions {
  /** City of Calgary main-road travel times for `/v2/routes`; omitted reads the environment. */
  calgaryTravelTimes?: CalgaryTravelTimesService;
  cameraProvider?: SafetyCameraProvider;
  clock?: () => Date;
  /** `null` disables community reports; omitted builds them from the environment. */
  communityReports?: CommunityReportService | null;
  contributionProvider?: ContributionProvider;
  contributionRateLimiter?: Pick<ContributionRateLimiter, 'consume'>;
  /** Declared provinces; omitted reads `NAVOSS_SERVICE_AREAS` and fails closed. */
  coverage?: ServiceCoverage;
  /**
   * `null` skips the per-province data check and publishes every declared province; omitted builds
   * the check from the environment. With a check, only provinces whose data answered are published.
   */
  coverageReadiness?: CoverageReadiness | null;
  /** Startup, background and request-triggered timing of the publication check. */
  coveragePublication?: Omit<CoveragePublicationOptions, 'onChange'>;
  /** `null` reports no database check; omitted builds it from the environment. */
  databaseReadiness?: DatabaseReadiness | null;
  driveBcEventProvider?: DriveBcRoadEventProvider;
  driveBcTrafficCameraProvider?: DriveBcTrafficCameraProvider;
  eventProvider?: CalgaryRoadEventProvider;
  enrichRoutes?: (
    routes: RouteAlternativeV2[],
  ) => RouteEnrichmentResult | Promise<RouteEnrichmentResult>;
  googlePlaceQueryBudget?: GooglePlaceQueryBudget;
  logger?: FastifyServerOptions['logger'];
  kelownaSafetyFacilityProvider?: KelownaSafetyFacilityProvider;
  /** Alberta, British Columbia and Ontario official events (`/v2/events`). */
  provincialRoadEvents?: ProvincialRoadEventService;
  productionSearch?: boolean;
  routeProvider?: RouteProvider;
  searchProvider?: SearchProvider;
  searchFixtures?: readonly SearchFixture[];
  torontoCameraProvider?: TorontoSafetyCameraProvider;
  trafficService?: TrafficService;
}

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const clock = options.clock ?? (() => new Date());
  const declaredCoverage = options.coverage ?? serviceCoverageFromEnvironment();
  const coverageReadiness =
    options.coverageReadiness === undefined
      ? createConfiguredCoverageReadiness(declaredCoverage)
      : (options.coverageReadiness ?? undefined);
  // Only provinces whose routing and search data have answered are published (and served).
  const publication =
    coverageReadiness === undefined
      ? createStaticCoveragePublication(declaredCoverage)
      : createCoveragePublication(declaredCoverage, coverageReadiness, {
          ...options.coveragePublication,
          onChange: (published, pending) => {
            const log =
              pending.length === 0 ? app.log.info.bind(app.log) : app.log.warn.bind(app.log);
            log({ pending, published }, 'Published coverage changed');
          },
        });
  const coverage = publishedCoverageView(publication);
  const cameraProvider = options.cameraProvider ?? createCalgarySafetyCameraProvider();
  const contributionProvider =
    options.contributionProvider ?? createConfiguredContributionProvider({ clock });
  const contributionRateLimiter: Pick<ContributionRateLimiter, 'consume'> &
    Partial<Pick<ContributionRateLimiter, 'close'>> =
    options.contributionRateLimiter ??
    createContributionRateLimiter({ clock: () => clock().getTime() });
  const communityReports =
    options.communityReports === undefined
      ? createConfiguredCommunityReportService({
          clock,
          isInCoverage: coverage.contains,
        })
      : (options.communityReports ?? undefined);
  const communityReportsLive =
    communityReports !== undefined && communityReports.publication !== 'shadow';
  const databaseReadiness =
    options.databaseReadiness === undefined
      ? createConfiguredDatabaseReadiness()
      : (options.databaseReadiness ?? undefined);
  const driveBcEventProvider = options.driveBcEventProvider ?? createDriveBcRoadEventProvider();
  const driveBcTrafficCameraProvider =
    options.driveBcTrafficCameraProvider ?? createDriveBcTrafficCameraProvider();
  const eventProvider =
    options.eventProvider ??
    createCalgaryRoadEventProvider({
      onFailure: (failure) => {
        app.log.warn(failure, 'Calgary road-event feed failed validation or loading');
      },
    });
  const fixtures = options.searchFixtures ?? CALGARY_SEARCH_FIXTURES;
  const googlePlaceQueryBudget =
    options.googlePlaceQueryBudget ?? createConfiguredGooglePlaceQueryBudget({ clock });
  const provincialRoadEvents =
    options.provincialRoadEvents ??
    createProvincialRoadEventService(
      createDefaultProvincialRoadEventFeeds(roadEventKeysFromEnvironment(), {
        onFailure: (failure) => {
          app.log.warn(failure, 'Official road-event feed failed validation or loading');
        },
      }),
    );
  const kelownaSafetyFacilityProvider =
    options.kelownaSafetyFacilityProvider ?? createKelownaSafetyFacilityProvider();
  const productionSearch = options.productionSearch ?? process.env.NOMINATIM_URL !== undefined;
  const routeProvider =
    options.routeProvider ??
    createConfiguredRouteProvider(undefined, {
      onDecodeFailure: (errorName) => {
        app.log.warn({ errorName }, 'Route metadata decoding failed; using legacy routing.');
      },
    });
  const closureRouting = createClosureRouting(routeProvider, provincialRoadEvents, {
    clock: () => clock().getTime(),
    onCounters: (counters) => {
      app.log.info({ closures: counters }, 'Official closure routing counters');
    },
  });
  // Bound to the logger once the app exists. It is told which maintenance step failed, no data.
  let reportTrafficFailure: (failure: TrafficMaintenanceFailure) => void = () => undefined;
  const trafficService =
    options.trafficService ??
    createConfiguredTrafficService({
      // Upload credentials are issued only to App Attest installations of community reports.
      attestation: communityReports,
      clock,
      onMaintenanceFailure: (failure) => {
        reportTrafficFailure(failure);
      },
    });
  // Bound to the logger once the app exists: counters and error names only, never a route.
  let logTravelTimes: (message: string, details: Record<string, unknown>) => void = () => undefined;
  const calgaryTravelTimes =
    options.calgaryTravelTimes ??
    createConfiguredCalgaryTravelTimesService({
      onFeedFailure: (failure) => {
        logTravelTimes('Calgary travel-times feed failed validation or loading', failure);
      },
      onSummary: (metrics) => {
        logTravelTimes('Calgary travel-times summary', { counters: metrics });
      },
    });
  // `/v1/config` is frozen for shipped clients and reports the licensed provider only.
  const providerLiveTraffic = routeProvider.source?.traffic === 'live';
  const liveTraffic = providerLiveTraffic || trafficService.mode === 'live';
  const enrichRoutes =
    options.enrichRoutes ?? ((routes: RouteAlternativeV2[]) => trafficService.enrichRoutes(routes));
  const searchProvider =
    options.searchProvider ??
    (productionSearch
      ? createProductionSearchProvider(fixtures, undefined, undefined, coverage)
      : createDevelopmentSearchProvider(fixtures, undefined, coverage));
  const torontoCameraProvider =
    options.torontoCameraProvider ?? createTorontoSafetyCameraProvider();
  const app = Fastify({
    logController: new LogController({ disableRequestLogging: true }),
    logger: options.logger ?? false,
    trustProxy: 'loopback, linklocal, uniquelocal',
  });
  reportTrafficFailure = (failure) => {
    app.log.error({ failure }, 'Community traffic maintenance failed');
  };
  logTravelTimes = (message, details) => {
    app.log.info(details, message);
  };

  app.addHook('onClose', async () => {
    closureRouting.close();
    publication.close();
    calgaryTravelTimes.close();
    driveBcEventProvider.stop?.();
    driveBcTrafficCameraProvider.stop?.();
    eventProvider.stop?.();
    provincialRoadEvents.stop();
    await Promise.all([
      communityReports?.close(),
      contributionProvider.close?.(),
      databaseReadiness?.close(),
      googlePlaceQueryBudget.close?.(),
      trafficService.close(),
    ]);
    contributionRateLimiter.close?.();
  });

  app.addHook('onReady', async () => {
    // Waits up to the startup window for the declared provinces' data, then serves what answered.
    await publication.start();
    communityReports?.start();
    contributionProvider.start?.();
    // Fails startup when traffic is enabled but its schema cannot be prepared.
    await trafficService.start();
    closureRouting.start();
    // Polls the City's feed and places the corridors in the background; never holds up startup.
    calgaryTravelTimes.start();
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(fastifySwagger, {
    openapi: {
      info: {
        description: 'Privacy-first navigation services for the NavOSS technical beta.',
        title: 'NavOSS API',
        version: SERVICE_VERSION,
      },
      openapi: '3.1.0',
      tags: [
        { description: 'Official municipal safety-camera locations', name: 'cameras' },
        {
          description: 'Attested, account-free community road reports (unofficial)',
          name: 'community',
        },
        { description: 'Application configuration', name: 'config' },
        { description: 'Anonymous bounded beta feedback submissions', name: 'contributions' },
        { description: 'Official and source-qualified road events', name: 'events' },
        { description: 'Fixed official public safety facilities', name: 'facilities' },
        { description: 'Privacy-preserving optional place enrichment', name: 'places' },
        { description: 'Driving route calculation and guidance', name: 'routes' },
        { description: 'Regional OpenStreetMap search with Calgary civic data', name: 'search' },
        { description: 'Service health and readiness', name: 'system' },
        { description: 'Opt-in community traffic sharing and flow', name: 'traffic' },
      ],
    },
    transform: jsonSchemaTransform,
  });

  app.setErrorHandler((error, request, reply) => {
    if (hasZodFastifySchemaValidationErrors(error)) {
      return reply
        .status(400)
        .type('application/problem+json')
        .send(
          createProblem(
            request,
            400,
            'invalid_request',
            'Invalid request',
            'The request does not match the API contract.',
          ),
        );
    }

    if (isResponseSerializationError(error)) {
      request.log.error(
        { errorName: errorName(error), requestId: request.id },
        'Response failed contract validation',
      );
      return reply
        .status(500)
        .type('application/problem+json')
        .send(
          createProblem(
            request,
            500,
            'internal_error',
            'Internal server error',
            'The service could not produce a valid response.',
          ),
        );
    }

    request.log.error(
      { errorName: errorName(error), requestId: request.id },
      'Unhandled request error',
    );
    return reply
      .status(500)
      .type('application/problem+json')
      .send(
        createProblem(
          request,
          500,
          'internal_error',
          'Internal server error',
          'The service could not complete the request.',
        ),
      );
  });

  app.setNotFoundHandler((request, reply) =>
    reply
      .status(404)
      .type('application/problem+json')
      .send(
        createProblem(
          request,
          404,
          'not_found',
          'Not found',
          'The requested resource does not exist.',
        ),
      ),
  );

  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  // Search, routes and the regional config serve only published coverage. Before any declared
  // province's data has answered, a request checks again first, so the API serves as soon as the
  // data answers; otherwise it is 503. A partial publication is topped up in the background.
  const requirePublishedCoverage = async (request: FastifyRequest, reply: FastifyReply) => {
    if (publication.current() === undefined) await publication.refresh();
    else void publication.refresh();
    if (publication.current() !== undefined) return;
    reply.status(503).type('application/problem+json');
    return reply.send(
      createProblem(
        request,
        503,
        'service_unavailable',
        'Service starting',
        'NavOSS is checking its map data. Try again in a moment.',
      ),
    );
  };
  await app.register(registerOfflineBundleManifest);

  typedApp.get(
    '/health',
    {
      schema: {
        description: 'Reports whether the API process is alive.',
        response: { 200: HealthResponseSchema },
        tags: ['system'],
      },
    },
    () => ({
      service: 'navoss-api' as const,
      status: 'ok' as const,
      timestamp: clock().toISOString(),
      version: SERVICE_VERSION,
    }),
  );

  typedApp.get(
    '/ready',
    {
      schema: {
        description: 'Reports whether dependencies required by the technical beta are ready.',
        response: {
          200: ReadinessResponseSchema,
          503: ReadinessResponseSchema,
        },
        tags: ['system'],
      },
    },
    async (request, reply) => {
      const timestamp = clock().toISOString();
      const searchFixturesReady = fixtures.length > 0;
      const enrichmentDegraded = routeProvider.isEnrichmentDegraded?.() === true;
      const routingProviderReady =
        routeProvider.isReady === undefined
          ? enrichmentDegraded
            ? true
            : undefined
          : await routeProvider.isReady();
      const searchProviderReady =
        productionSearch && searchProvider.isReady !== undefined
          ? await searchProvider.isReady()
          : productionSearch
            ? false
            : undefined;
      const databaseReady = await databaseReadiness?.isReady();
      const missingAreas =
        coverageReadiness === undefined
          ? undefined
          : (await publication.missingNow()).map(({ displayName }) => displayName);
      const isReady =
        searchFixturesReady &&
        routingProviderReady !== false &&
        searchProviderReady !== false &&
        databaseReady !== false &&
        (missingAreas === undefined || missingAreas.length === 0);

      if (!isReady) {
        reply.status(503);
      } else {
        reply.status(200);
      }

      const response: ReadinessResponse = {
        checks: {
          ...(missingAreas === undefined
            ? {}
            : {
                coverage: {
                  detail:
                    missingAreas.length === 0
                      ? `Routing and search data answer for ${declaredCoverage.displayName}.`
                      : `Routing or search data do not answer for ${missingAreas.join(', ')}.`,
                  status: missingAreas.length === 0 ? ('ready' as const) : ('not_ready' as const),
                },
              }),
          ...(databaseReady === undefined
            ? {}
            : {
                database: {
                  detail: databaseReady
                    ? 'The database is reachable.'
                    : 'The database is unavailable; database-backed features answer 503.',
                  status: databaseReady ? ('ready' as const) : ('not_ready' as const),
                },
              }),
          ...(routingProviderReady === undefined
            ? {}
            : {
                routingProvider: {
                  detail: routingProviderReady
                    ? enrichmentDegraded
                      ? 'Routing is ready via the legacy format; extended guidance is degraded after a protobuf decoding failure.'
                      : 'The routing provider is reachable.'
                    : 'The routing provider is unavailable.',
                  status: routingProviderReady ? ('ready' as const) : ('not_ready' as const),
                },
              }),
          ...(searchProviderReady === undefined
            ? {}
            : {
                searchProvider: {
                  detail: searchProviderReady
                    ? 'The production search provider is reachable.'
                    : 'The production search provider is unavailable.',
                  status: searchProviderReady ? ('ready' as const) : ('not_ready' as const),
                },
              }),
          searchFixtures: {
            detail: searchFixturesReady
              ? `${String(fixtures.length)} Calgary search fixtures loaded.`
              : 'No Calgary search fixtures are loaded.',
            status: searchFixturesReady ? 'ready' : 'not_ready',
          },
        },
        status: isReady ? 'ready' : 'not_ready',
        timestamp,
      };
      return response;
    },
  );

  typedApp.get(
    '/v1/cameras',
    {
      schema: {
        description: 'Returns official Calgary red-light and speed-on-green camera locations.',
        response: {
          200: SafetyCameraResponseSchema,
          503: ProblemDetailsSchema,
        },
        tags: ['cameras'],
      },
    },
    async (request, reply) => {
      try {
        return await cameraProvider.getCameras();
      } catch (error: unknown) {
        if (error instanceof CameraProviderError) {
          reply.status(503).type('application/problem+json');
          return createProblem(
            request,
            503,
            'service_unavailable',
            'Camera data unavailable',
            'Official Calgary safety-camera data could not be loaded right now.',
          );
        }

        throw error;
      }
    },
  );

  typedApp.get(
    '/v1/events',
    {
      schema: {
        description:
          'Returns source-qualified Calgary construction and current traffic incidents with freshness metadata.',
        response: {
          200: RoadEventResponseSchema,
          503: ProblemDetailsSchema,
        },
        tags: ['events'],
      },
    },
    async (request, reply) => {
      try {
        return await eventProvider.getRoadEvents();
      } catch (error: unknown) {
        if (error instanceof CalgaryRoadEventProviderError) {
          reply.status(503).type('application/problem+json');
          return createProblem(
            request,
            503,
            'service_unavailable',
            'Road data unavailable',
            'Official Calgary road-event data could not be loaded right now.',
          );
        }
        throw error;
      }
    },
  );

  typedApp.get(
    '/v2/events',
    {
      schema: {
        description:
          'Returns official road events for Alberta, British Columbia or Ontario from each configured source, newest first, with per-source freshness. `kelowna-bc` keeps the original DriveBC shape.',
        querystring: OfficialRoadEventQuerySchema,
        response: {
          200: OfficialRoadEventResponseSchema,
          503: ProblemDetailsSchema,
        },
        tags: ['events'],
      },
    },
    async (request, reply) => {
      const { region } = request.query;
      try {
        return region === 'kelowna-bc'
          ? await driveBcEventProvider.getRoadEvents()
          : await provincialRoadEvents.getRoadEvents(region);
      } catch (error: unknown) {
        if (
          error instanceof DriveBcRoadEventProviderError ||
          error instanceof ProvincialRoadEventsUnavailableError
        ) {
          reply.status(503).type('application/problem+json');
          return createProblem(
            request,
            503,
            'service_unavailable',
            'Road data unavailable',
            'Official road-event data for this region could not be loaded right now.',
          );
        }
        throw error;
      }
    },
  );

  typedApp.get(
    '/v1/config',
    {
      schema: {
        description: 'Returns mobile-client coverage, feature, and attribution configuration.',
        response: { 200: LegacyAppConfigResponseSchema },
        tags: ['config'],
      },
    },
    () =>
      createLegacyAppConfig(
        clock().toISOString(),
        productionSearch,
        providerLiveTraffic,
        communityReportsLive,
      ),
  );

  typedApp.get(
    '/v2/config',
    {
      schema: {
        description: 'Returns regional mobile-client coverage and feature configuration.',
        response: { 200: AppConfigResponseSchema, 503: ProblemDetailsSchema },
        tags: ['config'],
      },
      preHandler: requirePublishedCoverage,
    },
    () =>
      createAppConfig(
        coverage,
        clock().toISOString(),
        productionSearch,
        liveTraffic,
        communityReportsLive,
      ),
  );

  typedApp.post(
    '/v1/google-place-query-grants',
    {
      schema: {
        description:
          'Atomically reserves one anonymous Google Places UI Kit query under the monthly no-charge safety cap.',
        response: {
          200: GooglePlaceQueryGrantResponseSchema,
          503: ProblemDetailsSchema,
        },
        tags: ['places'],
      },
    },
    async (request, reply) => {
      try {
        return await googlePlaceQueryBudget.reserve();
      } catch {
        reply.status(503).type('application/problem+json');
        return createProblem(
          request,
          503,
          'service_unavailable',
          'Place details unavailable',
          'The optional Google place-details budget could not be reserved right now.',
        );
      }
    },
  );

  typedApp.post(
    '/v1/contributions',
    {
      schema: {
        body: ContributionSubmissionRequestSchema,
        description:
          'Accepts anonymous bounded beta feedback without accounts, device identifiers, or precise coordinates.',
        response: {
          202: ContributionSubmissionResponseSchema,
          429: ProblemDetailsSchema,
          503: ProblemDetailsSchema,
        },
        tags: ['contributions'],
      },
    },
    async (request, reply) => {
      if (!contributionRateLimiter.consume(request.ip)) {
        reply.status(429).header('retry-after', '3600').type('application/problem+json');
        return createProblem(
          request,
          429,
          'rate_limited',
          'Feedback submission rate limited',
          'Too many beta feedback submissions were received. Keep the local draft and try again later.',
        );
      }
      try {
        const accepted = await contributionProvider.submit(request.body);
        reply.status(202);
        return accepted;
      } catch (error: unknown) {
        if (error instanceof ContributionProviderError) {
          reply.status(503).type('application/problem+json');
          return createProblem(
            request,
            503,
            'service_unavailable',
            'Feedback submission unavailable',
            error.reason === 'full'
              ? 'The beta feedback queue is temporarily full. Keep the local draft and try again later.'
              : 'The beta feedback could not be stored right now. Keep the local draft and try again later.',
          );
        }
        throw error;
      }
    },
  );

  typedApp.get(
    '/v2/cameras',
    {
      schema: {
        description:
          'Returns official regional safety-camera locations with source-specific enforcement and direction fields.',
        querystring: OfficialSafetyCameraQuerySchema,
        response: {
          200: OfficialSafetyCameraResponseSchema,
          503: ProblemDetailsSchema,
        },
        tags: ['cameras'],
      },
    },
    async (request, reply) => {
      try {
        return await torontoCameraProvider.getCameras();
      } catch (error: unknown) {
        if (error instanceof TorontoCameraProviderError) {
          reply.status(503).type('application/problem+json');
          return createProblem(
            request,
            503,
            'service_unavailable',
            'Camera data unavailable',
            'Official Toronto red-light-camera data could not be loaded right now.',
          );
        }

        throw error;
      }
    },
  );

  typedApp.get(
    '/v2/traffic-cameras',
    {
      schema: {
        description:
          'Returns ordinary DriveBC HighwayCams traffic imagery locations. These are not enforcement cameras.',
        querystring: TrafficCameraQuerySchema,
        response: {
          200: TrafficCameraResponseSchema,
          503: ProblemDetailsSchema,
        },
        tags: ['cameras'],
      },
    },
    async (request, reply) => {
      try {
        return await driveBcTrafficCameraProvider.getCameras();
      } catch (error: unknown) {
        if (error instanceof DriveBcTrafficCameraProviderError) {
          reply.status(503).type('application/problem+json');
          return createProblem(
            request,
            503,
            'service_unavailable',
            'Traffic camera data unavailable',
            'Official DriveBC HighwayCams data could not be loaded right now.',
          );
        }
        throw error;
      }
    },
  );

  typedApp.get(
    '/v2/safety-facilities',
    {
      schema: {
        description:
          'Returns fixed official public RCMP facility locations in Kelowna. This is not live police or checkpoint data.',
        querystring: SafetyFacilityQuerySchema,
        response: {
          200: SafetyFacilityResponseSchema,
          503: ProblemDetailsSchema,
        },
        tags: ['facilities'],
      },
    },
    async (request, reply) => {
      try {
        return await kelownaSafetyFacilityProvider.getFacilities();
      } catch (error: unknown) {
        if (error instanceof KelownaSafetyFacilityProviderError) {
          reply.status(503).type('application/problem+json');
          return createProblem(
            request,
            503,
            'service_unavailable',
            'Safety facility data unavailable',
            'Official Kelowna RCMP facility data could not be loaded right now.',
          );
        }
        throw error;
      }
    },
  );

  typedApp.post(
    '/v1/search',
    {
      schema: {
        description:
          'Searches regional OpenStreetMap places plus indexed Calgary businesses and civic addresses.',
        body: SearchQuerySchema,
        response: {
          200: SearchResponseSchema,
          400: ProblemDetailsSchema,
          503: ProblemDetailsSchema,
        },
        tags: ['search'],
      },
      preHandler: requirePublishedCoverage,
    },
    (request, reply) => {
      const { category, latitude, longitude } = request.body;
      if (category !== undefined && (latitude === undefined || longitude === undefined)) {
        reply.status(400).type('application/problem+json');
        return createProblem(
          request,
          400,
          'invalid_request',
          'Nearby search needs a location',
          'Nearby categories require a supported search origin.',
        );
      }
      if (
        category !== undefined &&
        latitude !== undefined &&
        longitude !== undefined &&
        !coverage.contains({ latitude, longitude })
      ) {
        reply.status(400).type('application/problem+json');
        return createProblem(
          request,
          400,
          'invalid_request',
          'Search outside coverage',
          `Nearby categories are available only for locations in ${coverage.displayName}.`,
        );
      }
      return searchProvider.search(request.body);
    },
  );

  const routeRequestsInProgress = new WeakMap<FastifyRequest, () => void>();
  for (const version of ['v1', 'v2'] as const) {
    typedApp.post(
      `/${version}/routes`,
      {
        schema: {
          body: version === 'v2' ? RouteRequestV2Schema : RouteRequestSchema,
          description:
            version === 'v2'
              ? 'Calculates driving routes with optional lane guidance, signposts and posted-limit status.'
              : 'Calculates driving route alternatives for preview and guidance.',
          response: {
            200: version === 'v2' ? RouteResponseV2Schema : RouteResponseSchema,
            400: ProblemDetailsSchema,
            422: ProblemDetailsSchema,
            503: ProblemDetailsSchema,
          },
          tags: ['routes'],
        },
        // A route request in progress makes City travel-times shadow work give way to it.
        onRequest: (request, _reply, done) => {
          routeRequestsInProgress.set(request, calgaryTravelTimes.beginRequest());
          done();
        },
        onRequestAbort: (request, done) => {
          routeRequestsInProgress.get(request)?.();
          done();
        },
        onResponse: (request, _reply, done) => {
          routeRequestsInProgress.get(request)?.();
          done();
        },
        preHandler: requirePublishedCoverage,
        serializerCompiler: routeResponseSerializerCompiler,
      },
      async (request, reply) => {
        const routeCoordinates = [
          request.body.origin,
          ...(request.body.waypoints ?? []),
          request.body.destination,
        ];
        if (routeCoordinates.some((coordinate) => !coverage.contains(coordinate))) {
          reply.status(400).type('application/problem+json');
          return createProblem(
            request,
            400,
            'invalid_request',
            'Route outside coverage',
            `Driving route origins, waypoints and destinations must be within ${coverage.displayName}.`,
          );
        }
        // No declared road joins these areas (Alberta+BC and Ontario without the Prairies, Hawaii, or Nunavut).
        const disconnected = coverage.disconnectedAreas(routeCoordinates);
        if (disconnected !== undefined) {
          reply.status(400).type('application/problem+json');
          return createProblem(
            request,
            400,
            'invalid_request',
            'No route between these areas',
            `NavOSS can't plan a drive between ${disconnected.from.displayName} and ${disconnected.to.displayName}: no road it covers connects them.`,
          );
        }
        try {
          const routingProvider = version === 'v2' ? closureRouting.provider : routeProvider;
          const providerRoutes =
            version === 'v2' && routingProvider.getEnrichedRoutes !== undefined
              ? await routingProvider.getEnrichedRoutes(request.body)
              : await routingProvider.getRoutes(request.body);
          const source = routeProvider.source ?? {
            attribution: 'Routing by Valhalla using OpenStreetMap data' as const,
            degraded: true,
            id: 'valhalla-development' as const,
            mode: 'development' as const,
            traffic: 'unavailable' as const,
          };
          // Community speeds apply only to a free-flow base; never double-adjust licensed traffic.
          const enrichment =
            version === 'v2' && source.traffic === 'unavailable'
              ? await enrichRoutes(providerRoutes)
              : undefined;
          // City of Calgary travel times apply to the same free-flow base, never together with
          // community traffic in one response (community wins when it adjusted anything), and only
          // for a client that declared it can show them (`calgaryTravelTimes.enrich`).
          const cityEnrichment =
            version === 'v2' &&
            source.traffic === 'unavailable' &&
            enrichment?.trafficSource === undefined
              ? await calgaryTravelTimes.enrich(
                  enrichment?.routes ?? providerRoutes,
                  request.body,
                  async (points, signal) => {
                    // Traffic detours must retain the official-closure safety checks too.
                    const candidate = await closureRouting.getCandidateRoutes(
                      { ...request.body, alternatives: 0 },
                      {
                        excludeLocations: points.map((point) => ({
                          heading: point.headingDegrees,
                          heading_tolerance: AVOID_HEADING_TOLERANCE_DEGREES,
                          lat: point.latitude,
                          lon: point.longitude,
                          // Never snap to a node: at a fork that would exclude every edge
                          // within the heading tolerance, the clear exit too.
                          node_snap_tolerance: 0,
                        })),
                        signal,
                      },
                    );
                    return candidate?.routes ?? [];
                  },
                )
              : undefined;
          const routes = cityEnrichment?.routes ?? enrichment?.routes ?? providerRoutes;
          const trafficSource = cityEnrichment?.trafficSource ?? enrichment?.trafficSource;
          return {
            degraded: source.degraded,
            generatedAt: clock().toISOString(),
            routes,
            source: {
              attribution: source.attribution,
              id: source.id,
              mode: source.mode,
              traffic: trafficSource === undefined ? source.traffic : ('live' as const),
              ...(trafficSource === undefined ? {} : { trafficSource }),
            },
          };
        } catch (error: unknown) {
          // 422, not 400 or 404: shipped phones retry a 400 without its optional fields and fall
          // back to /v1/routes on a 404; every build shows this detail as the route error.
          if (error instanceof RouteNotFoundError) {
            reply.status(422).type('application/problem+json');
            return createProblem(
              request,
              422,
              'invalid_request',
              'No road route',
              'No road connects these places. Some are reached only by air, by water or by a winter road.',
            );
          }
          if (error instanceof RouteTooLongError) {
            reply.status(422).type('application/problem+json');
            return createProblem(
              request,
              422,
              'invalid_request',
              'Trip too long',
              'These places are too far apart for one trip. Choose a closer destination.',
            );
          }
          if (error instanceof RouteProviderError) {
            reply.status(503).type('application/problem+json');
            return createProblem(
              request,
              503,
              'service_unavailable',
              'Routing unavailable',
              'A driving route could not be calculated right now.',
            );
          }

          throw error;
        }
      },
    );
  }

  registerTrafficRoutes(app, trafficService, { clock });
  registerCommunityRoutes(typedApp, { clock, service: communityReports });

  typedApp.get(
    '/openapi.json',
    {
      schema: { hide: true },
    },
    () => app.swagger(),
  );

  await app.ready();
  return app;
}
