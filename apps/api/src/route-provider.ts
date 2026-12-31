import { createHash } from 'node:crypto';

import {
  compareRouteAlternatives,
  RoutePositionSchema,
  type RouteAlternative,
  type RouteRequest,
  type RouteAlternativeV2,
  type RouteRequestV2,
} from '@navoss/contracts';
import { z } from 'zod/v4';

import {
  primaryLegacyRoadName,
  spokenInstruction as legacySpokenInstruction,
} from './road-names.js';
import {
  buildValhallaPbfRequest,
  parseValhallaPbf,
  VALHALLA_NO_PATH,
  VALHALLA_PATH_TOO_LONG,
  ValhallaDecodeError,
  ValhallaRoutingError,
  type ValhallaExclusions,
} from './valhalla-pbf.js';

const DEFAULT_VALHALLA_URL = 'https://valhalla1.openstreetmap.de/route';
const DEFAULT_MAPBOX_TRAFFIC_URL = 'https://api.mapbox.com/directions/v5/mapbox/driving-traffic';
const ROUTE_TIMEOUT_MS = 8_000;

const ValhallaStepSchema = z.object({
  distance: z.number().nonnegative(),
  duration: z.number().nonnegative(),
  geometry: z.object({
    coordinates: z.array(RoutePositionSchema).min(2),
    type: z.literal('LineString'),
  }),
  maneuver: z.object({
    instruction: z.string().min(1),
    type: z.string().min(1),
  }),
  name: z.string(),
  voiceInstructions: z
    .array(
      z.object({
        announcement: z.string().min(1),
      }),
    )
    .optional(),
});

const ValhallaMaxspeedSchema = z.union([
  z.object({ speed: z.number().int().positive().max(250), unit: z.literal('km/h') }).strict(),
  z.object({ none: z.literal(true) }).strict(),
  z.object({ unknown: z.literal(true) }).strict(),
]);

const ValhallaResponseSchema = z.object({
  code: z.literal('Ok'),
  routes: z
    .array(
      z.object({
        distance: z.number().positive(),
        duration: z.number().positive(),
        geometry: z.object({
          coordinates: z.array(RoutePositionSchema).min(2),
          type: z.literal('LineString'),
        }),
        legs: z
          .array(
            z.object({
              annotation: z
                .object({ maxspeed: z.array(ValhallaMaxspeedSchema) })
                .strict()
                .optional(),
              steps: z.array(ValhallaStepSchema).min(1),
            }),
          )
          .min(1),
      }),
    )
    .min(1),
});

const MapboxTrafficResponseSchema = z.object({
  code: z.literal('Ok'),
  routes: z
    .array(
      z.object({
        distance: z.number().positive(),
        duration: z.number().positive(),
        duration_typical: z.number().positive(),
        geometry: z.object({
          coordinates: z.array(RoutePositionSchema).min(2),
          type: z.literal('LineString'),
        }),
        legs: z.array(z.object({ steps: z.array(ValhallaStepSchema).min(1) })).min(1),
      }),
    )
    .min(1),
});

export class RouteProviderError extends Error {
  public constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'RouteProviderError';
  }
}

/** The routing graph holds every place but no road (or ferry) route joins them. */
export class RouteNotFoundError extends RouteProviderError {
  public constructor(options?: ErrorOptions) {
    super('No road route joins these places.', options);
    this.name = 'RouteNotFoundError';
  }
}

/** The trip is longer than the routing engine plans in one route. */
export class RouteTooLongError extends RouteProviderError {
  public constructor(options?: ErrorOptions) {
    super('The trip is longer than one route can be.', options);
    this.name = 'RouteTooLongError';
  }
}

/** The error for a trip Valhalla refuses as asked; `undefined` for a failure of its own. */
function refusedTrip(
  codes: readonly number[],
  options?: ErrorOptions,
): RouteProviderError | undefined {
  if (codes.includes(VALHALLA_NO_PATH)) return new RouteNotFoundError(options);
  if (codes.includes(VALHALLA_PATH_TOO_LONG)) return new RouteTooLongError(options);
  return undefined;
}

function routingFailure(error: ValhallaRoutingError): RouteProviderError {
  return (
    refusedTrip(error.codes, { cause: error }) ??
    new RouteProviderError('The routing provider could not calculate a route.', {
      cause: error,
    })
  );
}

// Valhalla answers a JSON request with `error_code`, and an `osrm`-format request (the legacy
// path) with OSRM's own error body, where no path is `{"code":"NoRoute"}`.
const ValhallaJsonErrorSchema = z.object({
  code: z.string().optional(),
  error_code: z.number().optional(),
});
const OSRM_NO_ROUTE = 'NoRoute';

/** Internal upstream options, not part of either shipped route-request contract. */
export interface RouteProviderRequestOptions extends ValhallaExclusions {
  signal?: AbortSignal;
}

export interface RouteProvider {
  getRoutes(
    request: RouteRequest,
    options?: RouteProviderRequestOptions,
  ): Promise<RouteAlternative[]>;
  getEnrichedRoutes?(
    request: RouteRequestV2,
    options?: RouteProviderRequestOptions,
  ): Promise<RouteAlternativeV2[]>;
  /** Public closure geometry only, sent to the same self-hosted graph as routing. */
  getClosureGraph?(
    action: 'locate' | 'trace_attributes',
    body: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<unknown>;
  isEnrichmentDegraded?(): boolean;
  isReady?(): Promise<boolean>;
  source?: {
    attribution: 'Routing and traffic by Mapbox' | 'Routing by Valhalla using OpenStreetMap data';
    degraded: boolean;
    id: 'mapbox-traffic' | 'valhalla-development' | 'valhalla-self-hosted';
    mode: 'development' | 'production';
    traffic: 'live' | 'unavailable';
  };
}

export interface MapboxTrafficRouteProviderOptions {
  accessToken: string;
  clock?: () => number;
  endpoint?: string;
  fetchImplementation?: typeof fetch;
  now?: () => Date;
  readinessCacheMs?: number;
  vehicleLicenseConfirmed: boolean;
}

export function createConfiguredRouteProvider(
  environment: Readonly<Record<string, string | undefined>> = process.env,
  valhallaOptions: ValhallaRouteProviderOptions = {},
): RouteProvider {
  const configuredToken = environment.MAPBOX_ACCESS_TOKEN?.trim();
  const accessToken = configuredToken === '' ? undefined : configuredToken;
  const vehicleLicenseConfirmed = environment.MAPBOX_VEHICLE_LICENSE_CONFIRMED === '1';
  if (accessToken !== undefined || vehicleLicenseConfirmed) {
    return createMapboxTrafficRouteProvider({
      accessToken: accessToken ?? '',
      vehicleLicenseConfirmed,
    });
  }
  return createValhallaRouteProvider(valhallaOptions);
}

export interface ValhallaRouteProviderOptions {
  endpoint?: string;
  fetchImplementation?: typeof fetch;
  onDecodeFailure?: (errorName: string) => void;
  readinessEndpoint?: string;
}

function buildValhallaRequest(request: RouteRequest, exclusions?: ValhallaExclusions): unknown {
  const originRadius =
    request.originHorizontalAccuracyMeters === undefined
      ? undefined
      : Math.ceil(Math.min(100, Math.max(15, request.originHorizontalAccuracyMeters * 2)));
  const locations = [request.origin, ...(request.waypoints ?? []), request.destination].map(
    (coordinate, index) => ({
      lat: coordinate.latitude,
      lon: coordinate.longitude,
      ...('type' in coordinate && coordinate.type === 'through' ? { type: 'through' } : {}),
      ...(index === 0 && request.originHeadingDegrees !== undefined
        ? { heading: request.originHeadingDegrees, heading_tolerance: 45 }
        : {}),
      ...(index === 0 && originRadius !== undefined ? { radius: originRadius } : {}),
    }),
  );
  return {
    alternates: request.alternatives,
    ...(exclusions?.excludeLocations === undefined
      ? {}
      : { exclude_locations: exclusions.excludeLocations }),
    ...(exclusions?.excludePolygons === undefined
      ? {}
      : { exclude_polygons: exclusions.excludePolygons }),
    banner_instructions: true,
    costing: 'auto',
    ...(request.alternatives === 0 ? { date_time: { type: 0 } } : {}),
    costing_options: {
      auto: {
        exclude_unpaved: request.preferences.avoidUnpaved,
        use_ferry: request.preferences.avoidFerries ? 0 : 0.5,
        use_highways: request.preferences.avoidHighways ? 0 : 0.5,
        use_tolls: request.preferences.avoidTolls ? 0 : 0.5,
      },
    },
    format: 'osrm',
    annotations: ['maxspeed'],
    filters: {
      action: 'include',
      attributes: ['shape_attributes.speed_limit'],
    },
    language: 'en-US',
    locations,
    shape_format: 'geojson',
    turn_lanes: true,
    units: 'kilometers',
    voice_instructions: true,
  };
}

/**
 * Labels the true fastest-by-raw-duration route as `fastest`, independent of the array's
 * recommendation order. `compareRouteAlternatives` may rank a same-displayed-minute, shorter
 * route ahead of a route with a lower raw duration, so the label can no longer be assigned by
 * position; it must track which route is actually quickest to drive, with distance breaking an
 * exact-duration tie.
 */
export function applyFastestLabel<T extends { distanceMeters: number; durationSeconds: number }>(
  routes: T[],
): (T & { label: 'fastest' | 'alternative' })[] {
  let fastestIndex = 0;
  let fastest: T | undefined = routes[0];
  routes.forEach((candidate, index) => {
    if (
      fastest !== undefined &&
      (candidate.durationSeconds < fastest.durationSeconds ||
        (candidate.durationSeconds === fastest.durationSeconds &&
          candidate.distanceMeters < fastest.distanceMeters))
    ) {
      fastest = candidate;
      fastestIndex = index;
    }
  });
  return routes.map((route, index) => ({
    ...route,
    label: index === fastestIndex ? ('fastest' as const) : ('alternative' as const),
  }));
}

function normalizeRoutes(payload: z.infer<typeof ValhallaResponseSchema>): RouteAlternative[] {
  const routes = payload.routes
    .map((route, index) => {
      const speedLimitsKph = route.legs.flatMap(
        (leg) =>
          leg.annotation?.maxspeed.map((limit) => ('speed' in limit ? limit.speed : 0)) ?? [],
      );
      return {
        distanceMeters: route.distance,
        durationSeconds: route.duration,
        geometry: route.geometry.coordinates,
        id: `valhalla-${String(index + 1)}-${createHash('sha256')
          .update(JSON.stringify(route))
          .digest('hex')
          .slice(0, 16)}`,
        label: 'alternative' as const,
        ...(speedLimitsKph.length === route.geometry.coordinates.length - 1
          ? { speedLimitsKph }
          : {}),
        steps: route.legs.flatMap((leg) =>
          leg.steps.map((step) => {
            const spokenInstruction = step.voiceInstructions?.at(-1)?.announcement;
            return {
              distanceMeters: step.distance,
              durationSeconds: step.duration,
              geometry: step.geometry.coordinates,
              instruction: step.maneuver.instruction,
              maneuverType: step.maneuver.type,
              roadName: primaryLegacyRoadName(step.name),
              ...(spokenInstruction === undefined
                ? {}
                : { spokenInstruction: legacySpokenInstruction(spokenInstruction, []) }),
            };
          }),
        ),
      };
    })
    .sort(compareRouteAlternatives);
  return applyFastestLabel(routes);
}

function buildMapboxTrafficUrl(
  request: RouteRequest,
  endpoint: string,
  accessToken: string,
  departureTime: Date,
): URL {
  const coordinates = [request.origin, ...(request.waypoints ?? []), request.destination]
    .map(({ latitude, longitude }) => `${String(longitude)},${String(latitude)}`)
    .join(';');
  const url = new URL(`${endpoint.replace(/\/$/, '')}/${coordinates}`);
  const exclusions = [
    ...(request.preferences.avoidFerries ? ['ferry'] : []),
    ...(request.preferences.avoidHighways ? ['motorway'] : []),
    ...(request.preferences.avoidTolls ? ['toll'] : []),
    ...(request.preferences.avoidUnpaved ? ['unpaved'] : []),
  ];
  url.searchParams.set('access_token', accessToken);
  url.searchParams.set('alternatives', request.alternatives > 0 ? 'true' : 'false');
  url.searchParams.set('banner_instructions', 'true');
  url.searchParams.set('depart_at', departureTime.toISOString());
  url.searchParams.set('geometries', 'geojson');
  url.searchParams.set('language', 'en');
  url.searchParams.set('overview', 'full');
  url.searchParams.set('steps', 'true');
  url.searchParams.set('voice_instructions', 'true');
  url.searchParams.set('voice_units', 'metric');
  url.searchParams.set('waypoints_per_route', 'true');
  if (exclusions.length > 0) {
    url.searchParams.set('exclude', exclusions.join(','));
  }
  return url;
}

function normalizeMapboxTrafficRoutes(
  payload: z.infer<typeof MapboxTrafficResponseSchema>,
): RouteAlternative[] {
  const routes = payload.routes
    .map((route, index) => ({
      distanceMeters: route.distance,
      durationSeconds: route.duration,
      geometry: route.geometry.coordinates,
      id: `mapbox-${String(index + 1)}-${createHash('sha256')
        .update(JSON.stringify(route))
        .digest('hex')
        .slice(0, 16)}`,
      label: 'alternative' as const,
      steps: route.legs.flatMap((leg) =>
        leg.steps.map((step) => {
          const spokenInstruction = step.voiceInstructions?.at(-1)?.announcement;
          return {
            distanceMeters: step.distance,
            durationSeconds: step.duration,
            geometry: step.geometry.coordinates,
            instruction: step.maneuver.instruction,
            maneuverType: step.maneuver.type,
            roadName: step.name,
            ...(spokenInstruction === undefined ? {} : { spokenInstruction }),
          };
        }),
      ),
      traffic: {
        delaySeconds: Math.max(0, route.duration - route.duration_typical),
        typicalDurationSeconds: route.duration_typical,
      },
    }))
    .sort(compareRouteAlternatives);
  return applyFastestLabel(routes);
}

export function createMapboxTrafficRouteProvider(
  options: MapboxTrafficRouteProviderOptions,
): RouteProvider {
  const accessToken = options.accessToken.trim();
  if (!options.vehicleLicenseConfirmed) {
    throw new Error('Mapbox traffic routing requires a confirmed vehicle-use license.');
  }
  if (accessToken.length === 0) {
    throw new Error('A Mapbox access token is required for traffic routing.');
  }
  const endpoint = options.endpoint ?? DEFAULT_MAPBOX_TRAFFIC_URL;
  const fetchImplementation = options.fetchImplementation ?? fetch;
  const now = options.now ?? (() => new Date());
  const clock = options.clock ?? Date.now;
  const readinessCacheMs = options.readinessCacheMs ?? 5 * 60 * 1_000;
  let cachedReadiness: { expiresAt: number; value: boolean } | undefined;

  async function isReady(): Promise<boolean> {
    const currentTime = clock();
    if (cachedReadiness !== undefined && currentTime < cachedReadiness.expiresAt) {
      return cachedReadiness.value;
    }
    const readinessRequest: RouteRequest = {
      alternatives: 0,
      destination: { latitude: 51.0471, longitude: -114.0575 },
      origin: { latitude: 51.04427, longitude: -114.06309 },
      preferences: {
        avoidFerries: false,
        avoidHighways: false,
        avoidTolls: false,
        avoidUnpaved: false,
      },
    };
    let value = false;
    try {
      const response = await fetchImplementation(
        buildMapboxTrafficUrl(readinessRequest, endpoint, accessToken, now()),
        {
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(3_000),
        },
      );
      if (response.ok) {
        const payload: unknown = await response.json();
        value = MapboxTrafficResponseSchema.safeParse(payload).success;
      }
    } catch {
      value = false;
    }
    cachedReadiness = { expiresAt: currentTime + readinessCacheMs, value };
    return value;
  }

  return {
    async getRoutes(request) {
      let response: Response;
      try {
        response = await fetchImplementation(
          buildMapboxTrafficUrl(request, endpoint, accessToken, now()),
          {
            headers: { accept: 'application/json' },
            signal: AbortSignal.timeout(ROUTE_TIMEOUT_MS),
          },
        );
      } catch (error: unknown) {
        throw new RouteProviderError('The traffic routing provider could not be reached.', {
          cause: error,
        });
      }
      if (!response.ok) {
        throw new RouteProviderError(
          `The traffic routing provider returned status ${String(response.status)}.`,
        );
      }
      let payload: unknown;
      try {
        payload = await response.json();
      } catch (error: unknown) {
        throw new RouteProviderError('The traffic routing provider returned invalid JSON.', {
          cause: error,
        });
      }
      const parsed = MapboxTrafficResponseSchema.safeParse(payload);
      if (!parsed.success) {
        throw new RouteProviderError('The traffic routing provider response failed validation.');
      }
      return normalizeMapboxTrafficRoutes(parsed.data);
    },
    isReady,
    source: {
      attribution: 'Routing and traffic by Mapbox',
      degraded: false,
      id: 'mapbox-traffic',
      mode: 'production',
      traffic: 'live',
    },
  };
}

export function createValhallaRouteProvider(
  options: ValhallaRouteProviderOptions = {},
): RouteProvider {
  const endpoint = options.endpoint ?? process.env.VALHALLA_URL ?? DEFAULT_VALHALLA_URL;
  const fetchImplementation = options.fetchImplementation ?? fetch;
  const readinessEndpoint = options.readinessEndpoint ?? process.env.VALHALLA_STATUS_URL;
  const development = endpoint === DEFAULT_VALHALLA_URL;
  let enrichmentDegraded = false;

  const provider: RouteProvider = {
    ...(development
      ? {}
      : {
          async getClosureGraph(
            action: 'locate' | 'trace_attributes',
            body: Readonly<Record<string, unknown>>,
            signal?: AbortSignal,
          ): Promise<unknown> {
            try {
              const response = await fetchImplementation(new URL(action, endpoint), {
                body: JSON.stringify(body),
                headers: { 'content-type': 'application/json' },
                method: 'POST',
                redirect: 'error',
                signal: AbortSignal.any([
                  AbortSignal.timeout(3_000),
                  ...(signal === undefined ? [] : [signal]),
                ]),
              });
              if (!response.ok) throw new RouteProviderError('Closure placement failed.');
              return await response.json();
            } catch {
              // Neither upstream response content nor public event positions enter logs.
              throw new RouteProviderError('Closure placement failed.');
            }
          },
        }),
    async getEnrichedRoutes(request, requestOptions) {
      let response: Response;
      try {
        response = await fetchImplementation(endpoint, {
          body: buildValhallaPbfRequest(request, requestOptions) as BodyInit,
          headers: { 'Content-Type': 'application/x-protobuf' },
          method: 'POST',
          signal: AbortSignal.any([
            AbortSignal.timeout(ROUTE_TIMEOUT_MS),
            ...(requestOptions?.signal === undefined ? [] : [requestOptions.signal]),
          ]),
        });
      } catch (error: unknown) {
        throw new RouteProviderError('The routing provider could not be reached.', {
          cause: error,
        });
      }
      if (response.status === 400) {
        // Valhalla answers "no path" with 400 and its error in the protobuf body.
        try {
          parseValhallaPbf(new Uint8Array(await response.arrayBuffer()));
        } catch (error: unknown) {
          if (error instanceof ValhallaRoutingError) throw routingFailure(error);
        }
      }
      if (!response.ok) {
        throw new RouteProviderError(
          `The routing provider returned status ${String(response.status)}.`,
        );
      }
      let bytes: Uint8Array;
      try {
        bytes = new Uint8Array(await response.arrayBuffer());
      } catch (error: unknown) {
        throw new RouteProviderError('The routing provider response could not be received.', {
          cause: error,
        });
      }
      try {
        const routes = parseValhallaPbf(bytes);
        enrichmentDegraded = false;
        return applyFastestLabel(routes.sort(compareRouteAlternatives));
      } catch (error: unknown) {
        if (error instanceof ValhallaRoutingError) throw routingFailure(error);
        if (!(error instanceof ValhallaDecodeError)) throw error;
        // A protocol mismatch must not take routing down. Exactly one legacy fallback is
        // permitted for a received but undecodable response, never for a transport/status error.
        enrichmentDegraded = true;
        options.onDecodeFailure?.(error.name);
        return provider.getRoutes(request, requestOptions);
      }
    },
    isEnrichmentDegraded: () => enrichmentDegraded,
    async getRoutes(request, requestOptions) {
      let response: Response;

      try {
        response = await fetchImplementation(endpoint, {
          body: JSON.stringify(buildValhallaRequest(request, requestOptions)),
          headers: { 'content-type': 'application/json' },
          method: 'POST',
          signal: AbortSignal.any([
            AbortSignal.timeout(ROUTE_TIMEOUT_MS),
            ...(requestOptions?.signal === undefined ? [] : [requestOptions.signal]),
          ]),
        });
      } catch (error: unknown) {
        throw new RouteProviderError('The routing provider could not be reached.', {
          cause: error,
        });
      }

      if (response.status === 400) {
        const failure = ValhallaJsonErrorSchema.safeParse(await response.json().catch(() => null));
        const refused =
          failure.success && failure.data.error_code !== undefined
            ? refusedTrip([failure.data.error_code])
            : undefined;
        if (refused !== undefined) throw refused;
        // An `osrm`-format request answers with OSRM's own error body: no path is `NoRoute`.
        if (failure.success && failure.data.code === OSRM_NO_ROUTE) throw new RouteNotFoundError();
      }
      if (!response.ok) {
        throw new RouteProviderError(
          `The routing provider returned status ${String(response.status)}.`,
        );
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch (error: unknown) {
        throw new RouteProviderError('The routing provider returned invalid JSON.', {
          cause: error,
        });
      }

      const parsed = ValhallaResponseSchema.safeParse(payload);
      if (!parsed.success) {
        throw new RouteProviderError('The routing provider response failed validation.');
      }

      return normalizeRoutes(parsed.data);
    },
    ...(readinessEndpoint === undefined
      ? {}
      : {
          async isReady() {
            try {
              const response = await fetchImplementation(readinessEndpoint, {
                headers: { accept: 'application/json' },
                signal: AbortSignal.timeout(3_000),
              });
              return response.ok;
            } catch {
              return false;
            }
          },
        }),
    source: development
      ? {
          attribution: 'Routing by Valhalla using OpenStreetMap data',
          degraded: true,
          id: 'valhalla-development',
          mode: 'development',
          traffic: 'unavailable',
        }
      : {
          attribution: 'Routing by Valhalla using OpenStreetMap data',
          degraded: false,
          id: 'valhalla-self-hosted',
          mode: 'production',
          traffic: 'unavailable',
        },
  };
  return provider;
}
