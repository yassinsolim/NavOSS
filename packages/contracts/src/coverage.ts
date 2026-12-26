import { z } from 'zod/v4';

import {
  GeographicBoundsSchema,
  LatitudeSchema,
  LongitudeSchema,
  type Coordinate,
  type GeographicBounds,
} from './common.js';
import {
  COVERAGE_BOUNDARY_SOURCE_DATA,
  loadServiceAreaData,
  PROVINCE_PROFILES,
} from './coverage-data.js';
import { MEXICO_AREAS } from './coverage-data-mx.js';
import { UNITED_STATES_AREAS } from './coverage-data-us.js';
import { MEXICO_PROFILES, ROAD_CONNECTIONS, UNITED_STATES_PROFILES } from './coverage-profiles.js';
import { PROVINCIAL_ROAD_EVENT_ENVELOPES } from './official-road-event.js';

const BoundaryPositionSchema = z.tuple([LongitudeSchema, LatitudeSchema]);
const BoundaryRingSchema = z
  .array(BoundaryPositionSchema)
  .min(4)
  .superRefine((ring, context) => {
    const first = ring[0];
    const last = ring.at(-1);
    if (first?.[0] !== last?.[0] || first?.[1] !== last?.[1]) {
      context.addIssue({ code: 'custom', message: 'boundary rings must be closed' });
    }
  });

export const CoverageBoundarySchema = z
  .object({
    coordinates: z.array(z.array(BoundaryRingSchema).min(1)).min(1),
    type: z.literal('MultiPolygon'),
  })
  .strict();

export const ServiceAreaSchema = z
  .object({
    boundary: CoverageBoundarySchema,
    bounds: GeographicBoundsSchema.describe(
      'Retrieval/view bounds only; eligibility uses the boundary',
    ),
    countryCode: z.string().regex(/^[A-Z]{2}$/),
    displayName: z.string().min(1),
    id: z.string().regex(/^[a-z][a-z0-9-]*$/),
    provinceCode: z.string().min(1),
  })
  .strict();

export type CoverageBoundary = z.infer<typeof CoverageBoundarySchema>;
export type ServiceArea = z.infer<typeof ServiceAreaSchema>;

export const CoverageBoundarySourceSchema = z
  .object({
    attribution: z.string().min(1),
    datasetVersion: z.string().min(1),
    licenseUrl: z.url(),
    simplificationToleranceDegrees: z.number().nonnegative(),
    url: z.url(),
  })
  .strict();
export type CoverageBoundarySource = z.infer<typeof CoverageBoundarySourceSchema>;

export interface ProvinceTimeZone {
  timeZone: string;
  /** The part of the province where `timeZone` is certain; absent means the whole province. */
  within?: GeographicBounds;
}

export interface ProvinceProfile {
  /** Registered neighbours a public road or scheduled vehicle ferry joins directly. */
  connectsTo: readonly string[];
  readinessProbe: Coordinate;
  timeZones: readonly ProvinceTimeZone[];
}

export interface ProvinceRegistration extends ProvinceProfile {
  area: ServiceArea;
}

/** A generated boundary (`coverage-data-us.ts`, `coverage-data-mx.ts`), kept as text until used. */
export interface CompactServiceArea extends Pick<ServiceArea, 'displayName' | 'id'> {
  boundary: string;
  bounds: readonly [west: number, south: number, east: number, north: number];
  countryCode: CountryCode;
  provinceCode: string;
}

export type CountryCode = 'CA' | 'MX' | 'US';

interface CountryRegistry {
  boundarySource: CoverageBoundarySource;
  code: CountryCode;
  displayName: string;
  /** Cheap envelope: a coordinate outside it never evaluates the country's boundaries. */
  envelope: GeographicBounds;
  /** Coverage id when every area of the country is declared, and the `NAVOSS_SERVICE_AREAS` group. */
  id: string;
  load: () => readonly ServiceArea[];
  /** The name inside a list of countries. */
  listName: string;
  profiles: Readonly<Record<string, Omit<ProvinceProfile, 'connectsTo'>>>;
}

function expandAreas(areas: readonly CompactServiceArea[]): ServiceArea[] {
  return areas.map(({ boundary, bounds: [west, south, east, north], ...area }) => ({
    ...area,
    boundary: {
      // Generated and tested text: every area is validated against `ServiceAreaSchema` in tests.
      coordinates: JSON.parse(boundary) as CoverageBoundary['coordinates'],
      type: 'MultiPolygon',
    },
    bounds: {
      northEast: { latitude: north, longitude: east },
      southWest: { latitude: south, longitude: west },
    },
  }));
}

/** Registration order: it fixes the coverage id and name a server declares, Canada first. */
const COUNTRIES: readonly CountryRegistry[] = [
  {
    boundarySource: COVERAGE_BOUNDARY_SOURCE_DATA,
    code: 'CA',
    displayName: 'Canada',
    envelope: {
      northEast: { latitude: 84, longitude: -47 },
      southWest: { latitude: 41, longitude: -142 },
    },
    id: 'canada',
    listName: 'Canada',
    load: loadServiceAreaData,
    profiles: PROVINCE_PROFILES,
  },
  {
    boundarySource: {
      attribution: 'State boundaries: U.S. Census Bureau, TIGERweb (public domain), simplified.',
      datasetVersion: 'census-tigerweb-states-retrieved-2026-12-26',
      licenseUrl: 'https://www.usa.gov/government-copyright',
      simplificationToleranceDegrees: 0.004,
      url: 'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer/0',
    },
    code: 'US',
    displayName: 'United States',
    envelope: {
      northEast: { latitude: 72, longitude: -66 },
      southWest: { latitude: 18, longitude: -180 },
    },
    id: 'united-states',
    listName: 'the United States',
    load: () => expandAreas(UNITED_STATES_AREAS),
    profiles: UNITED_STATES_PROFILES,
  },
  {
    boundarySource: {
      attribution:
        'State boundaries: INEGI, Marco Geoestadístico, December 2025, simplified and extended about 1 km offshore by NavOSS. INEGI does not endorse this product.',
      datasetVersion: 'inegi-marco-geoestadistico-2025-12',
      licenseUrl: 'https://www.inegi.org.mx/inegi/terminos.html',
      simplificationToleranceDegrees: 0.004,
      url: 'https://gaia.inegi.org.mx/wscatgeo/v2/geo/mgee',
    },
    code: 'MX',
    displayName: 'Mexico',
    envelope: {
      northEast: { latitude: 33, longitude: -86 },
      southWest: { latitude: 14, longitude: -119 },
    },
    id: 'mexico',
    listName: 'Mexico',
    load: () => expandAreas(MEXICO_AREAS),
    profiles: MEXICO_PROFILES,
  },
];

/** `NAVOSS_SERVICE_AREAS` group and coverage id for every registered country. */
export const NORTH_AMERICA_COVERAGE_ID = 'north-america';

const registries = new Map<CountryCode, readonly ProvinceRegistration[]>();
const registeredAreas = new Map<CountryCode, readonly ServiceArea[]>();

function roadNeighbours(id: string, declared: readonly string[]): readonly string[] {
  const reverse = Object.entries(ROAD_CONNECTIONS).flatMap(([from, to]) =>
    to.includes(id) ? [from] : [],
  );
  return [...declared, ...(ROAD_CONNECTIONS[id] ?? []), ...reverse];
}

function countryRegistry(country: CountryRegistry): readonly ProvinceRegistration[] {
  const known = registries.get(country.code);
  if (known !== undefined) return known;
  const profiles: Readonly<Record<string, Partial<ProvinceProfile> | undefined>> = country.profiles;
  const registry = country.load().map((area) => {
    const { connectsTo = [], readinessProbe, timeZones } = profiles[area.id] ?? {};
    if (readinessProbe === undefined || timeZones === undefined) {
      throw new Error(`Province ${area.id} has no registry profile.`);
    }
    return { area, connectsTo: roadNeighbours(area.id, connectsTo), readinessProbe, timeZones };
  });
  registries.set(country.code, registry);
  return registry;
}

/**
 * Every province and state NavOSS has a sourced boundary for, or those of one country.
 * Registration alone serves nothing. Each country is built on first use, not when the module loads:
 * the boundaries are about 2 MB of source the app must not evaluate at start, and a trip inside
 * Canada never needs the American or Mexican ones.
 */
export function provinceRegistry(country?: CountryCode): readonly ProvinceRegistration[] {
  return COUNTRIES.filter(({ code }) => country === undefined || code === country).flatMap(
    countryRegistry,
  );
}

/** The registered service areas, in registration order (see `provinceRegistry`). */
export function registeredServiceAreas(country?: CountryCode): readonly ServiceArea[] {
  if (country === undefined) return COUNTRIES.flatMap(({ code }) => registeredServiceAreas(code));
  const known = registeredAreas.get(country) ?? provinceRegistry(country).map(({ area }) => area);
  registeredAreas.set(country, known);
  return known;
}

/** One registered province or state. Countries are searched in order, so Canada loads alone. */
export function provinceById(id: string): ProvinceRegistration | undefined {
  for (const country of COUNTRIES) {
    // The profile key says which country to load.
    if (!Object.hasOwn(country.profiles, id)) continue;
    return countryRegistry(country).find(({ area }) => area.id === id);
  }
  return undefined;
}

export const COVERAGE_BOUNDARY_SOURCE = COVERAGE_BOUNDARY_SOURCE_DATA;
/** The boundary sources behind a declared coverage, in registration order. */
export function boundarySourcesFor(areas: readonly ServiceArea[]): CoverageBoundarySource[] {
  return COUNTRIES.filter(({ code }) => areas.some((area) => area.countryCode === code)).map(
    ({ boundarySource }) => boundarySource,
  );
}
/** What a server declares when it is not told otherwise: the deployed Alberta+BC data. */
export const DEFAULT_SERVICE_AREA_IDS: readonly string[] = ['alberta', 'british-columbia'];

export function isCoordinateInBounds(coordinate: Coordinate, bounds: GeographicBounds): boolean {
  return (
    coordinate.latitude >= bounds.southWest.latitude &&
    coordinate.latitude <= bounds.northEast.latitude &&
    coordinate.longitude >= bounds.southWest.longitude &&
    coordinate.longitude <= bounds.northEast.longitude
  );
}

function isCoordinateInRing(
  coordinate: Coordinate,
  ring: CoverageBoundary['coordinates'][number][number],
): boolean {
  let inside = false;
  for (let index = 1; index < ring.length; index += 1) {
    const previous = ring[index - 1];
    const current = ring[index];
    if (previous === undefined || current === undefined) continue;
    const [x1, y1] = previous;
    const [x2, y2] = current;
    const x = coordinate.longitude;
    const y = coordinate.latitude;
    // Include the recorded boundary itself, without buffering it into neighbouring jurisdictions.
    const cross = (x - x1) * (y2 - y1) - (y - y1) * (x2 - x1);
    if (
      Math.abs(cross) <= 1e-10 &&
      x >= Math.min(x1, x2) &&
      x <= Math.max(x1, x2) &&
      y >= Math.min(y1, y2) &&
      y <= Math.max(y1, y2)
    )
      return true;
    if (y1 > y !== y2 > y && x < x1 + ((y - y1) * (x2 - x1)) / (y2 - y1)) {
      inside = !inside;
    }
  }
  return inside;
}

export function isCoordinateInBoundary(
  coordinate: Coordinate,
  boundary: CoverageBoundary,
): boolean {
  for (const polygon of boundary.coordinates) {
    const exterior = polygon[0];
    if (exterior === undefined || !isCoordinateInRing(coordinate, exterior)) continue;
    let inHole = false;
    for (let index = 1; index < polygon.length; index += 1) {
      const hole = polygon[index];
      if (hole !== undefined && isCoordinateInRing(coordinate, hole)) {
        inHole = true;
        break;
      }
    }
    if (!inHole) return true;
  }
  return false;
}

function isCoordinateInArea(coordinate: Coordinate, area: ServiceArea): boolean {
  return (
    isCoordinateInBounds(coordinate, area.bounds) &&
    isCoordinateInBoundary(coordinate, area.boundary)
  );
}

/**
 * The registered province or state containing a coordinate, whether or not this server serves it.
 * Where simplified national boundaries overlap by a few metres, Canada is asked first.
 */
export function provinceForCoordinate(coordinate: Coordinate): ProvinceRegistration | undefined {
  for (const country of COUNTRIES) {
    if (!isCoordinateInBounds(coordinate, country.envelope)) continue;
    const found = countryRegistry(country).find(({ area }) => isCoordinateInArea(coordinate, area));
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The IANA zone that certainly applies at a coordinate, or `undefined` where it is not certain. */
export function provinceTimeZone(coordinate: Coordinate): string | undefined {
  return provinceForCoordinate(coordinate)?.timeZones.find(
    ({ within }) => within === undefined || isCoordinateInBounds(coordinate, within),
  )?.timeZone;
}

/** "Alberta", "Alberta and British Columbia", "Alberta, British Columbia and Ontario". */
export function listDisplayNames(names: readonly string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${String(names.at(-1))}`;
}

export interface DisconnectedAreas {
  from: ServiceArea;
  to: ServiceArea;
}

/** The provinces one server declares, with the eligibility rules every request follows. */
export interface ServiceCoverage {
  readonly areas: readonly ServiceArea[];
  /** Retrieval envelope only. It must never authorize a search result or route. */
  readonly bounds: GeographicBounds;
  readonly displayName: string;
  readonly id: string;
  readonly areaForCoordinate: (coordinate: Coordinate) => ServiceArea | undefined;
  readonly contains: (coordinate: Coordinate) => boolean;
  /** The first pair of served places whose provinces no declared road connects. */
  readonly disconnectedAreas: (coordinates: readonly Coordinate[]) => DisconnectedAreas | undefined;
}

/** A country with more declared areas than this, but not all, is named as "parts of" it. */
const MAXIMUM_LISTED_AREAS = 13;

/** Names a complete country (or all three) as such rather than listing its areas. */
function coverageIdentity(areas: readonly ServiceArea[]): { displayName: string; id: string } {
  const ids: string[] = [];
  const names: string[] = [];
  const complete: CountryRegistry[] = [];
  for (const country of COUNTRIES) {
    const declared = areas.filter(({ countryCode }) => countryCode === country.code);
    if (declared.length === 0) continue;
    if (declared.length === Object.keys(country.profiles).length) {
      complete.push(country);
      ids.push(country.id);
      names.push(country.listName);
    } else {
      ids.push(...declared.map(({ id }) => id));
      if (declared.length > MAXIMUM_LISTED_AREAS) names.push(`parts of ${country.listName}`);
      else names.push(...declared.map(({ displayName }) => displayName));
    }
  }
  const only = ids.length === 1 ? complete[0] : undefined;
  if (only !== undefined) return { displayName: only.displayName, id: only.id };
  return {
    displayName: listDisplayNames(names),
    id: complete.length === COUNTRIES.length ? NORTH_AMERICA_COVERAGE_ID : ids.join('-'),
  };
}

/**
 * Fails closed: an unknown, repeated or empty list throws, so a server never declares a province
 * it has no boundary for. The coverage id and name follow registry order, not the input order.
 */
export function createServiceCoverage(ids: readonly string[]): ServiceCoverage {
  if (ids.length === 0) throw new Error('At least one service area must be declared.');
  const byId = new Map<string, ProvinceRegistration>();
  for (const id of ids) {
    if (byId.has(id)) throw new Error(`Service area ${id} is declared twice.`);
    const registration = provinceById(id);
    if (registration === undefined) {
      throw new Error(`Service area ${id} is not in the province registry.`);
    }
    byId.set(id, registration);
  }
  // Only the countries that were declared are evaluated.
  const registrations = COUNTRIES.filter(({ profiles }) =>
    ids.some((id) => Object.hasOwn(profiles, id)),
  )
    .flatMap(countryRegistry)
    .filter(({ area }) => byId.has(area.id));
  const areas = registrations.map(({ area }) => area);
  // Declared provinces joined only through declared neighbours share a component.
  const component = new Map<string, number>();
  for (const { area } of registrations) {
    if (component.has(area.id)) continue;
    const label = component.size;
    const pending = [area.id];
    for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
      if (component.has(id)) continue;
      component.set(id, label);
      const neighbours = byId.get(id)?.connectsTo ?? [];
      pending.push(...neighbours.filter((next) => byId.has(next)));
    }
  }
  const areaForCoordinate = (coordinate: Coordinate) =>
    areas.find((area) => isCoordinateInArea(coordinate, area));
  return {
    areaForCoordinate,
    areas,
    bounds: areas.reduce(
      (bounds, area) => ({
        northEast: {
          latitude: Math.max(bounds.northEast.latitude, area.bounds.northEast.latitude),
          longitude: Math.max(bounds.northEast.longitude, area.bounds.northEast.longitude),
        },
        southWest: {
          latitude: Math.min(bounds.southWest.latitude, area.bounds.southWest.latitude),
          longitude: Math.min(bounds.southWest.longitude, area.bounds.southWest.longitude),
        },
      }),
      {
        northEast: { latitude: -90, longitude: -180 },
        southWest: { latitude: 90, longitude: 180 },
      },
    ),
    contains: (coordinate) => areaForCoordinate(coordinate) !== undefined,
    disconnectedAreas: (coordinates) => {
      let first: ServiceArea | undefined;
      for (const coordinate of coordinates) {
        const area = areaForCoordinate(coordinate);
        if (area === undefined) continue;
        if (first === undefined) first = area;
        else if (component.get(area.id) !== component.get(first.id))
          return { from: first, to: area };
      }
      return undefined;
    },
    ...coverageIdentity(areas),
  };
}

/**
 * Reads a comma-separated declaration such as `alberta,british-columbia,ontario`. A country id
 * (`canada`, `united-states`, `mexico`) or `north-america` stands for every area it contains.
 */
export function parseServiceAreaIds(value: string | undefined): readonly string[] {
  if (value === undefined) return DEFAULT_SERVICE_AREA_IDS;
  return value.split(',').flatMap((entry) => {
    const id = entry.trim();
    return serviceAreaGroup(id) ?? [id];
  });
}

/** The area ids behind a country id or `north-america`; `undefined` for anything else. */
export function serviceAreaGroup(id: string): readonly string[] | undefined {
  const countries = COUNTRIES.filter(
    (country) => id === NORTH_AMERICA_COVERAGE_ID || country.id === id,
  );
  if (countries.length === 0) return undefined;
  return countries.flatMap(({ profiles }) => Object.keys(profiles));
}

export const CoverageOverlaySchema = z
  .object({
    bounds: GeographicBoundsSchema,
    displayName: z.string().min(1),
    id: z.string().min(1),
    serviceAreaId: z.string().min(1),
    /** `local-overlay`: a city's own data. `provincial-overlay`: one province's official feed. */
    scope: z.enum(['local-overlay', 'provincial-overlay']),
    services: z
      .array(
        z.enum([
          'civic-search',
          'safety-cameras',
          'road-events',
          'traffic-cameras',
          'safety-facilities',
        ]),
      )
      .min(1),
  })
  .strict();
export type CoverageOverlay = z.infer<typeof CoverageOverlaySchema>;

// These municipal overlays are not province-wide routing/search coverage.
export const CALGARY_REGION_BOUNDS: GeographicBounds = {
  northEast: { latitude: 51.212, longitude: -113.859 },
  southWest: { latitude: 50.842, longitude: -114.316 },
};
export const KELOWNA_REGION_BOUNDS: GeographicBounds = {
  northEast: { latitude: 50.15, longitude: -119.2 },
  southWest: { latitude: 49.7, longitude: -119.65 },
};
/** Where Toronto's red-light camera list is shown; the city publishes nothing outside it. */
export const TORONTO_CAMERA_BOUNDS: GeographicBounds = {
  northEast: { latitude: 43.86, longitude: -79.1 },
  southWest: { latitude: 43.58, longitude: -79.64 },
};

function provincialRoadEvents(
  serviceAreaId: keyof typeof PROVINCIAL_ROAD_EVENT_ENVELOPES,
  displayName: string,
): CoverageOverlay {
  const { east, north, south, west } = PROVINCIAL_ROAD_EVENT_ENVELOPES[serviceAreaId];
  return {
    bounds: {
      northEast: { latitude: north, longitude: east },
      southWest: { latitude: south, longitude: west },
    },
    displayName,
    id: `${serviceAreaId}-road-events`,
    scope: 'provincial-overlay',
    serviceAreaId,
    services: ['road-events'],
  };
}

/**
 * Every regional data overlay, each with the only area it covers. Routing and search coverage never
 * implies one: outside these there are no cameras and no official road events, and the server says
 * so by not declaring them. A provincial envelope reaches past the border, so `serviceAreaId`
 * decides too (see `overlaysForCoordinate`).
 */
export const LOCAL_OVERLAY_AREAS: CoverageOverlay[] = [
  {
    bounds: CALGARY_REGION_BOUNDS,
    displayName: 'Calgary municipal overlays',
    id: 'calgary-ab',
    serviceAreaId: 'alberta',
    scope: 'local-overlay',
    services: ['civic-search', 'safety-cameras', 'road-events'],
  },
  {
    bounds: KELOWNA_REGION_BOUNDS,
    displayName: 'Kelowna local overlays',
    id: 'kelowna-bc',
    serviceAreaId: 'british-columbia',
    scope: 'local-overlay',
    services: ['road-events', 'traffic-cameras', 'safety-facilities'],
  },
  {
    bounds: TORONTO_CAMERA_BOUNDS,
    displayName: 'Toronto red-light cameras',
    id: 'toronto-on',
    serviceAreaId: 'ontario',
    scope: 'local-overlay',
    services: ['safety-cameras'],
  },
  provincialRoadEvents('alberta', 'Alberta official road events'),
  provincialRoadEvents('british-columbia', 'British Columbia official road events'),
  provincialRoadEvents('ontario', 'Ontario official road events'),
];

/** The regional overlays that apply at a coordinate: inside the box and inside its province. */
export function overlaysForCoordinate(coordinate: Coordinate): readonly CoverageOverlay[] {
  const boxed = LOCAL_OVERLAY_AREAS.filter(({ bounds }) =>
    isCoordinateInBounds(coordinate, bounds),
  );
  if (boxed.length === 0) return boxed;
  const province = provinceForCoordinate(coordinate)?.area.id;
  return boxed.filter(({ serviceAreaId }) => serviceAreaId === province);
}
