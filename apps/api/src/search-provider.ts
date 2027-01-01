import {
  CALGARY_REGION_BOUNDS,
  isCoordinateInBounds,
  type CountryCode,
  type SearchCategory,
  type SearchQuery,
  type SearchResponse,
  type SearchResult,
  type ServiceCoverage,
} from '@navoss/contracts';
import { z } from 'zod/v4';

import { createPostgresCalgarySearchProvider } from './calgary-search-provider.js';
import { CALGARY_SEARCH_FIXTURES, type SearchFixture } from './fixtures.js';
import { searchFixtures } from './search.js';
import { DEFAULT_SERVICE_COVERAGE } from './service-coverage.js';
import {
  normalizeSearchText,
  placeSearchQueryVariants,
  streetDirectionVariants,
} from './search-text.js';
import {
  canonicalSearchName,
  civicAddress,
  searchLocation,
  searchNameConfidence,
  type SearchLocation,
} from './search-presentation.js';
import { postalCodeQuery, searchQualifiers, type SearchQualifiers } from './search-region.js';

const DEFAULT_PHOTON_URL = 'https://photon.komoot.io/api/';
const PHOTON_TIMEOUT_MS = 3_000;
const NOMINATIM_TIMEOUT_MS = 4_000;
const EARTH_RADIUS_METERS = 6_371_000;
const DUPLICATE_RADIUS_METERS = 150;
const ADDRESSED_PLACE_RADIUS_METERS = 250;
const CAMPUS_DUPLICATE_RADIUS_METERS = 1_000;
const NOMINATIM_TEXT_VIEWBOX_RADIUS = { latitude: 0.35, longitude: 0.5 };

interface SearchResultMetadata {
  /** Normalised alternative and local-language names: "ciudad de mexico" for "Mexico City". */
  alternativeNames?: ReadonlySet<string>;
  exactAlias?: string;
  isEntrance?: boolean;
  location: SearchLocation;
  members?: readonly SearchResult[];
  osmType?: string;
  /** Without spaces, as a query's qualifier holds it. */
  postalCode?: string;
  providerConfidence: number;
  rawCategory?: string;
  /** Set on an unnamed result presented as its civic address: true for the address point. */
  addressPoint?: boolean;
}

const metadataByResult = new WeakMap<SearchResult, SearchResultMetadata>();

export function isCalgarySearchCoordinate(coordinate: {
  latitude: number;
  longitude: number;
}): boolean {
  return isCoordinateInBounds(coordinate, CALGARY_REGION_BOUNDS);
}

export const SEARCH_CATEGORY_TYPES = {
  apparel: new Set(['clothes']),
  art: new Set(['gallery']),
  atm: new Set(['atm']),
  attraction: new Set(['attraction', 'theme_park']),
  bar: new Set(['bar', 'biergarten', 'pub']),
  'beauty-salon': new Set(['beauty', 'hairdresser']),
  'beauty-supply': new Set(['cosmetics', 'perfumery']),
  cafe: new Set(['cafe']),
  'car-dealer': new Set(['car']),
  'car-repair': new Set(['car_repair', 'tyres']),
  'car-wash': new Set(['car_wash']),
  'charging-station': new Set(['charging_station']),
  cinema: new Set(['cinema']),
  convenience: new Set(['convenience']),
  dessert: new Set(['confectionery', 'ice_cream', 'pastry']),
  'dry-cleaning': new Set(['dry_cleaning']),
  electronics: new Set(['computer', 'electronics', 'mobile_phone']),
  fuel: new Set(['fuel']),
  grocery: new Set(['supermarket']),
  gym: new Set(['fitness_centre', 'sports_centre']),
  healthcare: new Set(['clinic', 'hospital']),
  'home-garden': new Set(['doityourself', 'garden_centre', 'hardware']),
  hotel: new Set(['hotel', 'motel']),
  library: new Set(['library']),
  'live-music': new Set(['music_venue']),
  museum: new Set(['museum']),
  nightlife: new Set(['nightclub']),
  park: new Set(['garden', 'nature_reserve', 'park', 'playground', 'recreation_ground']),
  parking: new Set(['parking']),
  pharmacy: new Set(['pharmacy']),
  'post-office': new Set(['post_office']),
  restaurant: new Set(['fast_food', 'food_court', 'restaurant']),
  'shopping-centre': new Set(['mall', 'retail']),
  'sporting-goods': new Set(['sports']),
  takeout: new Set(['fast_food']),
} as const satisfies Record<SearchCategory, ReadonlySet<string>>;
export const NOMINATIM_CATEGORY_QUERIES = {
  apparel: '[apparel]',
  art: '[art]',
  atm: '[atm]',
  attraction: '[attraction]',
  bar: '[bar]',
  'beauty-salon': '[beauty-salon]',
  'beauty-supply': '[beauty-supply]',
  cafe: '[cafe]',
  'car-dealer': '[car-dealer]',
  'car-repair': '[car-repair]',
  'car-wash': '[car-wash]',
  'charging-station': '[charging-station]',
  cinema: '[cinema]',
  convenience: '[convenience]',
  dessert: '[dessert]',
  'dry-cleaning': '[dry-cleaning]',
  electronics: '[electronics]',
  fuel: '[fuel]',
  grocery: '[grocery]',
  gym: '[gym]',
  healthcare: '[healthcare]',
  'home-garden': '[home-garden]',
  hotel: '[hotel]',
  library: '[library]',
  'live-music': '[live-music]',
  museum: '[museum]',
  nightlife: '[nightlife]',
  park: '[park]',
  parking: '[parking]',
  pharmacy: '[pharmacy]',
  'post-office': '[post-office]',
  restaurant: '[restaurant]',
  'shopping-centre': '[shopping-centre]',
  'sporting-goods': '[sporting-goods]',
  takeout: '[takeout]',
} as const satisfies Record<SearchCategory, string>;
const NOMINATIM_CATEGORY_VIEWBOX_RADII = [
  { latitude: 0.012, longitude: 0.015 },
  { latitude: 0.03, longitude: 0.04 },
  { latitude: 0.06, longitude: 0.08 },
] as const;

// Consumer-facing place kinds for provider metadata. Raw tags remain separate so category
// filtering never has to interpret presentation text.
const SEARCH_CATEGORY_LABELS = {
  apparel: 'clothing store',
  art: 'art gallery',
  atm: 'ATM',
  attraction: 'attraction',
  bar: 'bar',
  'beauty-salon': 'beauty salon',
  'beauty-supply': 'beauty supply',
  cafe: 'café',
  'car-dealer': 'car dealer',
  'car-repair': 'auto repair',
  'car-wash': 'car wash',
  'charging-station': 'EV charging',
  cinema: 'cinema',
  convenience: 'convenience store',
  dessert: 'dessert shop',
  'dry-cleaning': 'dry cleaning',
  electronics: 'electronics store',
  fuel: 'gas station',
  grocery: 'grocery store',
  gym: 'gym',
  healthcare: 'healthcare',
  'home-garden': 'home & garden',
  hotel: 'hotel',
  library: 'library',
  'live-music': 'live music',
  museum: 'museum',
  nightlife: 'nightclub',
  park: 'park',
  parking: 'parking',
  pharmacy: 'pharmacy',
  'post-office': 'post office',
  restaurant: 'restaurant',
  'shopping-centre': 'shopping centre',
  'sporting-goods': 'sporting goods',
  takeout: 'takeout',
} as const satisfies Record<SearchCategory, string>;

const CUISINE_PLACE_TYPES: Record<string, true> = {
  restaurant: true,
  fast_food: true,
  cafe: true,
};
// Descriptions accompany raw detail objects through filtering without adding transport fields.
// Weak keys release the metadata when the request results are discarded.
const descriptionsByDetails = new WeakMap<NonNullable<SearchResult['details']>, string>();

const OMITTED_PLACE_CATEGORIES: Record<string, true> = {
  yes: true,
  no: true,
  unknown: true,
  other: true,
  poi: true,
  'point of interest': true,
  point_of_interest: true,
  amenity: true,
  shop: true,
  building: true,
  commercial: true,
  administrative: true,
  house: true,
  residential: true,
  primary: true,
  secondary: true,
  tertiary: true,
  service: true,
  road: true,
};

const RAW_CATEGORY_LABELS: Record<string, string> = {};
for (const category of Object.keys(SEARCH_CATEGORY_TYPES) as SearchCategory[]) {
  for (const tag of SEARCH_CATEGORY_TYPES[category]) {
    RAW_CATEGORY_LABELS[tag] ??= SEARCH_CATEGORY_LABELS[category];
  }
}
RAW_CATEGORY_LABELS.fast_food = 'fast food';
RAW_CATEGORY_LABELS.food_court = 'food court';
RAW_CATEGORY_LABELS.pub = 'pub';
RAW_CATEGORY_LABELS.biergarten = 'beer garden';
RAW_CATEGORY_LABELS.retail = 'retail area';
RAW_CATEGORY_LABELS.wholesale = 'warehouse store';
RAW_CATEGORY_LABELS.university = 'university';
RAW_CATEGORY_LABELS.college = 'college';
RAW_CATEGORY_LABELS.aerodrome = 'airport';
RAW_CATEGORY_LABELS.train_station = 'train station';
RAW_CATEGORY_LABELS.station = 'train station';
RAW_CATEGORY_LABELS.platform = 'transit platform';
RAW_CATEGORY_LABELS.stop = 'transit stop';
RAW_CATEGORY_LABELS.stop_position = 'transit stop';
RAW_CATEGORY_LABELS.bus_stop = 'bus stop';
RAW_CATEGORY_LABELS.alcohol = 'liquor store';

function nominatimPlaceDescription(
  result: z.infer<typeof NominatimResultSchema>,
): string | undefined {
  const osmClass = result.category ?? result.class;
  if (osmClass === 'entrance') return result.type === 'main' ? 'main entrance' : 'entrance';
  if (osmClass === 'highway' && result.type !== 'bus_stop') return undefined;
  if (osmClass === 'boundary') return undefined;
  if (
    ['railway', 'public_transport', 'building'].includes(osmClass ?? '') &&
    ['station', 'train_station', 'stop', 'stop_position', 'platform'].includes(result.type ?? '')
  ) {
    if (result.extratags?.station === 'light_rail' || result.extratags?.light_rail === 'yes') {
      return 'LRT station';
    }
    if (result.extratags?.station === 'subway' || result.extratags?.subway === 'yes') {
      return 'subway station';
    }
  }
  return result.type === undefined
    ? undefined
    : finalizeDetailCategory(result.type, result.extratags?.cuisine);
}

// Use the first explicitly tagged cuisine, never a guess from a business name. Limit it to two
// plain words so combining it with a place kind produces a useful short description.
function normalizedCuisineWord(cuisine: string | undefined): string | undefined {
  if (cuisine === undefined) return undefined;
  const firstValue = (cuisine.split(';')[0] ?? '')
    .trim()
    .toLocaleLowerCase('en-CA')
    .replaceAll('_', ' ');
  return /^[a-z]+( [a-z]+)?$/.test(firstValue) ? firstValue : undefined;
}

export function finalizeDetailCategory(rawCategory: string, cuisine?: string): string | undefined {
  const rawTag = rawCategory.trim().toLocaleLowerCase('en-CA');
  if (rawTag === '' || OMITTED_PLACE_CATEGORIES[rawTag] === true) return undefined;
  const words = rawTag.replaceAll(/[_-]+/g, ' ').split(/\s+/).filter(Boolean);
  if (words.length > 3 || !words.every((word) => /^[\p{L}]+$/u.test(word))) return undefined;
  const baseLabel =
    (Object.hasOwn(RAW_CATEGORY_LABELS, rawTag) ? RAW_CATEGORY_LABELS[rawTag] : undefined) ??
    words.join(' ');
  const cuisineWord =
    CUISINE_PLACE_TYPES[rawTag] === true ? normalizedCuisineWord(cuisine) : undefined;
  if (cuisineWord === undefined || cuisineWord === baseLabel) return baseLabel;
  const description = `${cuisineWord} ${baseLabel}`;
  return description.split(/\s+/).length <= 3 ? description : baseLabel;
}

function finalizeResultDetails(result: SearchResult): SearchResult {
  if (result.details?.category === undefined) return result;
  const category =
    descriptionsByDetails.get(result.details) ?? finalizeDetailCategory(result.details.category);
  const details = { ...result.details };
  delete details.category;
  if (category !== undefined) details.category = category;
  const finalized: SearchResult = { ...result };
  if (Object.keys(details).length === 0) delete finalized.details;
  else finalized.details = details;
  metadataByResult.set(finalized, resultMetadata(result));
  return finalized;
}

function nominatimViewbox(
  query: SearchQuery,
  coverage: ServiceCoverage,
  radius: { latitude: number; longitude: number } | undefined = query.category === undefined
    ? undefined
    : NOMINATIM_CATEGORY_VIEWBOX_RADII.at(-1),
): string {
  if (
    radius === undefined ||
    query.latitude === undefined ||
    query.longitude === undefined ||
    !coverage.contains({ latitude: query.latitude, longitude: query.longitude })
  ) {
    return [
      coverage.bounds.southWest.longitude,
      coverage.bounds.northEast.latitude,
      coverage.bounds.northEast.longitude,
      coverage.bounds.southWest.latitude,
    ].join(',');
  }
  const west = Math.max(coverage.bounds.southWest.longitude, query.longitude - radius.longitude);
  const north = Math.min(coverage.bounds.northEast.latitude, query.latitude + radius.latitude);
  const east = Math.min(coverage.bounds.northEast.longitude, query.longitude + radius.longitude);
  const south = Math.max(coverage.bounds.southWest.latitude, query.latitude - radius.latitude);
  return [west, north, east, south].map((value) => String(Number(value.toFixed(3)))).join(',');
}

const PhotonFeatureSchema = z.object({
  geometry: z.object({
    coordinates: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]),
    type: z.literal('Point'),
  }),
  properties: z.looseObject({
    district: z.string().optional(),
    city: z.string().optional(),
    country: z.string().optional(),
    housenumber: z.string().optional(),
    name: z.string().optional(),
    osm_id: z.union([z.number(), z.string()]),
    osm_key: z.string().optional(),
    osm_type: z.string().optional(),
    osm_value: z.string().optional(),
    postcode: z.string().optional(),
    state: z.string().optional(),
    suburb: z.string().optional(),
    street: z.string().optional(),
    type: z.string().optional(),
  }),
  type: z.literal('Feature'),
});

const PhotonResponseSchema = z.object({
  features: z.array(PhotonFeatureSchema),
  type: z.literal('FeatureCollection'),
});

const NominatimResultSchema = z.looseObject({
  address: z.record(z.string(), z.string()).optional(),
  addresstype: z.string().optional(),
  category: z.string().optional(),
  class: z.string().optional(),
  display_name: z.string().min(1),
  extratags: z
    .record(z.string(), z.string())
    .nullish()
    .transform((value) => value ?? undefined),
  importance: z.number().optional(),
  lat: z.coerce.number().min(-90).max(90),
  lon: z.coerce.number().min(-180).max(180),
  name: z.string().optional(),
  namedetails: z.record(z.string(), z.string()).nullish(),
  // A postal code computed from its addresses is no OpenStreetMap object and has neither. That is
  // how Nominatim holds most American and Canadian codes.
  osm_id: z.union([z.number(), z.string()]).optional(),
  osm_type: z.string().min(1).optional(),
  type: z.string().optional(),
});

const NominatimResponseSchema = z.array(NominatimResultSchema);

export interface SearchProviderOptions {
  /** Search only around the query's origin, skipping the coverage-wide pool. */
  nearbyOnly?: boolean;
}

export interface SearchProvider {
  isReady?(): Promise<boolean>;
  search(query: SearchQuery, options?: SearchProviderOptions): Promise<SearchResponse>;
}

export interface PhotonSearchProviderOptions {
  coverage?: ServiceCoverage;
  endpoint?: string;
  fetchImplementation?: typeof fetch;
  now?: () => Date;
}

export interface NominatimSearchProviderOptions {
  coverage?: ServiceCoverage;
  datasetVersion?: string;
  endpoint?: string;
  fetchImplementation?: typeof fetch;
  now?: () => Date;
}

function categoryFor(
  properties: z.infer<typeof PhotonFeatureSchema>['properties'],
): SearchResult['category'] {
  if (properties.type === 'house' || properties.housenumber !== undefined) {
    return 'address';
  }
  if (properties.type === 'street') {
    return 'street';
  }
  if (['city', 'district', 'locality', 'suburb'].includes(properties.type ?? '')) {
    return 'neighborhood';
  }
  if (['amenity', 'aeroway', 'leisure', 'shop', 'tourism'].includes(properties.osm_key ?? '')) {
    return 'poi';
  }
  return properties.name === undefined ? 'address' : 'landmark';
}

function displayName(properties: z.infer<typeof PhotonFeatureSchema>['properties']): string {
  const name = nonEmptyText(properties.name);
  if (name !== undefined) {
    return name;
  }
  const address = [properties.housenumber, properties.street].filter(Boolean).join(' ');
  return address.length > 0 ? address : 'Unnamed place';
}

function displayLabel(properties: z.infer<typeof PhotonFeatureSchema>['properties']): string {
  const name = displayName(properties);
  const address = [properties.housenumber, properties.street].filter(Boolean).join(' ');
  const locality = [properties.city, properties.state, properties.postcode]
    .filter(Boolean)
    .join(', ');
  const parts = [name];

  if (address.length > 0 && normalizeSearchText(address) !== normalizeSearchText(name)) {
    parts.push(address);
  }
  if (
    locality.length > 0 &&
    !parts.some((part) => normalizeSearchText(part) === normalizeSearchText(locality))
  ) {
    parts.push(locality);
  }
  return parts.join(', ');
}

function normalizePhotonResults(
  payload: z.infer<typeof PhotonResponseSchema>,
  query: SearchQuery,
  coverage: ServiceCoverage,
): SearchResult[] {
  return payload.features
    .filter((feature) =>
      coverage.contains({
        latitude: feature.geometry.coordinates[1],
        longitude: feature.geometry.coordinates[0],
      }),
    )
    .map((feature, index) => {
      const detailCategory = query.includeDetails
        ? nonEmptyText(feature.properties.osm_value)
        : undefined;
      const normalized: SearchResult = {
        category: categoryFor(feature.properties),
        center: {
          latitude: feature.geometry.coordinates[1],
          longitude: feature.geometry.coordinates[0],
        },
        confidence: Math.max(0.55, 0.92 - index * 0.06),
        ...(detailCategory === undefined ? {} : { details: { category: detailCategory } }),
        id: `photon:${feature.properties.osm_type ?? 'unknown'}:${String(feature.properties.osm_id)}`,
        label: displayLabel(feature.properties),
        name: displayName(feature.properties),
      };
      metadataByResult.set(normalized, {
        location: searchLocation(normalized.name, normalized.label, {
          city: feature.properties.city,
          country: feature.properties.country,
          house_number: feature.properties.housenumber,
          postcode: feature.properties.postcode,
          road: feature.properties.street,
          state: feature.properties.state,
          suburb: feature.properties.suburb ?? feature.properties.district,
        }),
        ...(feature.properties.osm_type === undefined
          ? {}
          : { osmType: feature.properties.osm_type }),
        providerConfidence: normalized.confidence,
        ...(feature.properties.osm_value === undefined
          ? {}
          : { rawCategory: feature.properties.osm_value }),
      });
      return normalized;
    });
}

function nominatimCategory(
  result: z.infer<typeof NominatimResultSchema>,
  addressOnly: boolean,
): SearchResult['category'] {
  if (addressOnly || ['house', 'building'].includes(result.addresstype ?? '')) {
    return 'address';
  }
  if (
    ['road', 'street', 'footway', 'path'].includes(result.addresstype ?? '') ||
    ((result.category ?? result.class) === 'highway' && result.osm_type === 'way')
  ) {
    return 'street';
  }
  if (
    ['city', 'borough', 'suburb', 'quarter', 'neighbourhood', 'postcode'].includes(
      result.addresstype ?? '',
    )
  ) {
    return 'neighborhood';
  }
  if (
    ['amenity', 'shop', 'tourism', 'leisure', 'aeroway', 'railway', 'public_transport'].includes(
      result.category ?? result.class ?? '',
    )
  ) {
    return 'poi';
  }
  return 'landmark';
}

/** "100 Queen Street West" from Nominatim's structured address, when it has both parts. */
function nominatimCivicAddress(result: z.infer<typeof NominatimResultSchema>): string | undefined {
  const houseNumber = nonEmptyText(result.address?.house_number);
  const road = nonEmptyText(
    result.address?.road ??
      result.address?.pedestrian ??
      result.address?.footway ??
      result.address?.path,
  );
  if (houseNumber === undefined || road === undefined) return undefined;
  return normalizeSearchText(road).startsWith(`${normalizeSearchText(houseNumber)} `)
    ? road
    : civicAddress(houseNumber, road, result.address?.country_code);
}

const ALTERNATIVE_NAME_KEY = /^(?:name|alt_name|official_name|short_name)(?::(?:en|es|fr))?$/u;

function alternativeNames(result: z.infer<typeof NominatimResultSchema>): ReadonlySet<string> {
  return new Set(
    Object.entries(result.namedetails ?? {})
      .filter(([key]) => ALTERNATIVE_NAME_KEY.test(key))
      .flatMap(([, names]) => names.split(';').map(normalizeSearchText))
      .filter(Boolean),
  );
}

const SETTLEMENT_TYPES = new Set(['city', 'town', 'village', 'hamlet', 'municipality', 'postcode']);

/**
 * Same-named streets, addresses and towns recur across a country, and any place can share its
 * city's name with one in another country; the state or province tells them apart. Named places in
 * a Canadian city keep the shorter label they have always had.
 */
function locationWithRegion(
  location: SearchLocation,
  result: z.infer<typeof NominatimResultSchema>,
  category: SearchResult['category'],
): SearchLocation {
  const { region } = location;
  if (region === undefined) return location;
  if (SETTLEMENT_TYPES.has(result.addresstype ?? '')) {
    const isPostalCode = result.addresstype === 'postcode';
    const parts = [isPostalCode ? location.city : undefined, region].filter(
      (part, index, all) =>
        part !== undefined && part !== result.name && all.indexOf(part) === index,
    );
    return { ...location, subtitle: parts.join(', ') };
  }
  const isAmbiguous =
    category === 'address' ||
    category === 'street' ||
    (result.address?.country_code?.toLowerCase() ?? 'ca') !== 'ca';
  return isAmbiguous &&
    location.subtitle !== '' &&
    !normalizeSearchText(location.subtitle).endsWith(normalizeSearchText(region))
    ? { ...location, subtitle: `${location.subtitle}, ${region}` }
    : location;
}

/** An unnamed result's breadcrumb starts with its house number: "100, Queen Street West, …". */
function breadcrumbName(displayName: string): string | undefined {
  const [first, second] = displayName.split(',').map((part) => part.trim());
  if (first === undefined || first === '') return undefined;
  return /^\d+[\p{L}\d/-]*$/u.test(first) && second !== undefined && second !== ''
    ? `${first} ${second}`
    : first;
}

function nonEmptyText(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized === '' ? undefined : normalized;
}

function normalizeNominatimResults(
  payload: z.infer<typeof NominatimResponseSchema>,
  query: SearchQuery,
  coverage: ServiceCoverage,
): SearchResult[] {
  const normalizedQuery = normalizeSearchText(query.q);
  return payload
    .filter((result) =>
      coverage.contains({
        latitude: result.lat,
        longitude: result.lon,
      }),
    )
    .map((result) => {
      const sourceName = nonEmptyText(result.name);
      // Nominatim names an unnamed object (an address point, or a bench or payphone that only
      // carries the civic address) "", and its breadcrumb starts with the bare house number.
      const civicAddress = nominatimCivicAddress(result);
      const addressOnly =
        sourceName === undefined &&
        result.addresstype !== 'postcode' &&
        (civicAddress !== undefined || /^\s*\d/u.test(result.display_name));
      const name =
        sourceName ?? civicAddress ?? breadcrumbName(result.display_name) ?? 'Unnamed place';
      // For a text search such an object is the address it was found by; for a category search
      // its tag is what was asked for.
      const presentedAsAddress = addressOnly && query.category === undefined;
      const rawCategory = presentedAsAddress ? undefined : result.type;
      const category = nominatimCategory(result, presentedAsAddress);
      const normalizedName = normalizeSearchText(name);
      const normalizedLabel = normalizeSearchText(result.display_name);
      const words = normalizedQuery.split(' ').filter(Boolean);
      let confidence = 0.55;

      if (normalizedName === normalizedQuery || normalizedLabel === normalizedQuery) {
        confidence = 0.98;
      } else if (normalizedName.startsWith(normalizedQuery)) {
        confidence = 0.94;
      } else if (normalizedLabel.startsWith(normalizedQuery)) {
        confidence = 0.92;
      } else if (normalizedName.includes(normalizedQuery)) {
        confidence = 0.86;
      } else if (words.every((word) => normalizedLabel.includes(word))) {
        confidence = 0.8;
      }

      const openingHours = nonEmptyText(result.extratags?.opening_hours);
      const phone = nonEmptyText(result.extratags?.phone ?? result.extratags?.['contact:phone']);
      const website = nonEmptyText(
        result.extratags?.website ?? result.extratags?.['contact:website'],
      );
      const wheelchair = nonEmptyText(result.extratags?.wheelchair);
      const placeDescription = presentedAsAddress ? undefined : nominatimPlaceDescription(result);

      const normalized: SearchResult = {
        category,
        center: { latitude: result.lat, longitude: result.lon },
        confidence,
        ...(query.includeDetails
          ? {
              details: {
                address: result.display_name,
                ...(rawCategory === undefined ? {} : { category: rawCategory }),
                ...(openingHours ? { openingHours } : {}),
                ...(phone ? { phone } : {}),
                ...(website ? { website } : {}),
                ...(wheelchair ? { wheelchair } : {}),
              },
            }
          : {}),
        id:
          result.osm_type === undefined || result.osm_id === undefined
            ? `nominatim:${result.addresstype ?? 'place'}:${result.address?.country_code ?? ''}:${name}`
            : `nominatim:${result.osm_type}:${String(result.osm_id)}`,
        label: result.display_name,
        name,
      };
      const location = searchLocation(name, result.display_name, result.address);
      const postalCode = nonEmptyText(result.address?.postcode);
      metadataByResult.set(normalized, {
        isEntrance:
          (result.extratags?.entrance === 'main' ||
            ((result.category ?? result.class) === 'entrance' && result.type === 'main')) &&
          !['no', 'private'].includes(result.extratags?.access ?? '') &&
          !['no', 'private'].includes(
            result.extratags?.motor_vehicle ?? result.extratags?.vehicle ?? '',
          ),
        alternativeNames: alternativeNames(result),
        location: locationWithRegion(location, result, category),
        ...(result.osm_type === undefined ? {} : { osmType: result.osm_type }),
        ...(postalCode === undefined
          ? {}
          : { postalCode: normalizeSearchText(postalCode).replaceAll(' ', '') }),
        providerConfidence: confidence,
        ...(presentedAsAddress
          ? { addressPoint: ['house', 'building'].includes(result.type ?? '') }
          : {}),
        ...(rawCategory === undefined ? {} : { rawCategory }),
      });
      if (
        query.includeDetails &&
        placeDescription !== undefined &&
        normalized.details !== undefined
      ) {
        descriptionsByDetails.set(normalized.details, placeDescription);
      }
      return normalized;
    });
}

export function buildPhotonSearchUrl(
  query: SearchQuery,
  endpoint = DEFAULT_PHOTON_URL,
  coverage: ServiceCoverage = DEFAULT_SERVICE_COVERAGE,
): string {
  const url = new URL(endpoint);
  url.searchParams.set(
    'bbox',
    [
      coverage.bounds.southWest.longitude,
      coverage.bounds.southWest.latitude,
      coverage.bounds.northEast.longitude,
      coverage.bounds.northEast.latitude,
    ].join(','),
  );
  url.searchParams.set('lang', 'en');
  url.searchParams.set('limit', String(query.limit));
  url.searchParams.set('q', query.q);
  if (query.latitude !== undefined && query.longitude !== undefined) {
    url.searchParams.set('lat', String(query.latitude));
    url.searchParams.set('lon', String(query.longitude));
  }
  return url.toString();
}

export function buildNominatimSearchUrl(
  query: SearchQuery,
  endpoint: string,
  categoryRadius?: { latitude: number; longitude: number },
  coverage: ServiceCoverage = DEFAULT_SERVICE_COVERAGE,
  /** Look the postal code up as one, instead of also matching house numbers and road refs. */
  postal?: { countries: readonly CountryCode[]; postalCode: string },
): string {
  const url = new URL('search', endpoint.endsWith('/') ? endpoint : `${endpoint}/`);
  url.searchParams.set('accept-language', 'en-CA,en');
  url.searchParams.set('addressdetails', '1');
  url.searchParams.set('bounded', '1');
  url.searchParams.set('extratags', '1');
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('limit', String(query.limit));
  url.searchParams.set('namedetails', '1');
  if (postal === undefined) {
    url.searchParams.set(
      'q',
      query.category === undefined ? query.q : NOMINATIM_CATEGORY_QUERIES[query.category],
    );
  } else {
    url.searchParams.set('countrycodes', postal.countries.join(',').toLowerCase());
    url.searchParams.set('postalcode', postal.postalCode);
  }
  url.searchParams.set('viewbox', nominatimViewbox(query, coverage, categoryRadius));
  return url.toString();
}

export function createFixtureSearchProvider(
  fixtures: readonly SearchFixture[] = CALGARY_SEARCH_FIXTURES,
  coverage: ServiceCoverage = DEFAULT_SERVICE_COVERAGE,
): SearchProvider {
  return {
    search(query) {
      const response = searchFixtures(fixtures, query);
      for (const result of response.results) {
        if (
          result.confidence === 1 &&
          normalizeSearchText(result.name) !== normalizeSearchText(query.q)
        ) {
          const metadata = resultMetadata(result);
          metadata.exactAlias = normalizeSearchText(query.q);
        }
      }
      return Promise.resolve({
        ...response,
        results: mergeResults([response.results], query, query.limit, coverage).map(
          finalizeResultDetails,
        ),
      });
    },
  };
}

export function createPhotonSearchProvider(
  options: PhotonSearchProviderOptions = {},
): SearchProvider {
  const endpoint = options.endpoint ?? process.env.PHOTON_URL ?? DEFAULT_PHOTON_URL;
  const coverage = options.coverage ?? DEFAULT_SERVICE_COVERAGE;
  const fetchImplementation = options.fetchImplementation ?? fetch;
  const now = options.now ?? (() => new Date());

  return {
    async search(query) {
      const response = await fetchImplementation(buildPhotonSearchUrl(query, endpoint, coverage), {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(PHOTON_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new Error(`Photon returned status ${String(response.status)}.`);
      }
      const parsed = PhotonResponseSchema.parse(await response.json());
      return {
        degraded: true,
        results: mergeResults(
          [normalizePhotonResults(parsed, query, coverage)],
          query,
          query.limit,
          coverage,
        ),
        source: {
          datasetVersion: 'openstreetmap-continuous',
          freshness: 'fresh',
          id: 'photon-development',
          updatedAt: now().toISOString(),
        },
      };
    },
  };
}

export function createNominatimSearchProvider(
  options: NominatimSearchProviderOptions,
): SearchProvider {
  const endpoint = options.endpoint ?? process.env.NOMINATIM_URL;
  if (endpoint === undefined) {
    throw new Error('NOMINATIM_URL is required for production search.');
  }
  const datasetVersion =
    options.datasetVersion ??
    process.env.NOMINATIM_DATASET_VERSION ??
    'alberta-british-columbia-geofabrik';
  const coverage = options.coverage ?? DEFAULT_SERVICE_COVERAGE;
  const fetchImplementation = options.fetchImplementation ?? fetch;
  const now = options.now ?? (() => new Date());
  const countries = new Set(coverage.areas.map(({ countryCode }) => countryCode));

  return {
    async isReady() {
      try {
        const statusUrl = new URL('status', endpoint.endsWith('/') ? endpoint : `${endpoint}/`);
        const response = await fetchImplementation(statusUrl, {
          headers: { accept: 'text/plain', 'user-agent': 'NavOSS/0.1' },
          signal: AbortSignal.timeout(NOMINATIM_TIMEOUT_MS),
        });
        return response.ok;
      } catch {
        return false;
      }
    },
    async search(query, options = {}) {
      const categoryRadii =
        query.latitude !== undefined &&
        query.longitude !== undefined &&
        coverage.contains({ latitude: query.latitude, longitude: query.longitude })
          ? query.category === undefined
            ? options.nearbyOnly === true
              ? [NOMINATIM_TEXT_VIEWBOX_RADIUS]
              : [NOMINATIM_TEXT_VIEWBOX_RADIUS, undefined]
            : NOMINATIM_CATEGORY_VIEWBOX_RADII
          : [undefined];
      const urls = [
        ...new Set(
          categoryRadii.map((radius) => buildNominatimSearchUrl(query, endpoint, radius, coverage)),
        ),
      ];
      // Local and provincial pools start together and share one timeout budget.
      const signal = AbortSignal.timeout(NOMINATIM_TIMEOUT_MS);
      const request = async (url: string) => {
        const response = await fetchImplementation(url, {
          headers: { accept: 'application/json', 'user-agent': 'NavOSS/0.1' },
          signal,
        });
        if (!response.ok) {
          throw new Error(`Nominatim returned status ${String(response.status)}.`);
        }
        return normalizeNominatimResults(
          NominatimResponseSchema.parse(await response.json()),
          query,
          coverage,
        );
      };
      const postal = query.category === undefined ? postalCodeQuery(query.q, countries) : undefined;
      let settled: PromiseSettledResult<SearchResult[]>[] =
        postal === undefined
          ? []
          : await Promise.allSettled([
              request(buildNominatimSearchUrl(query, endpoint, undefined, coverage, postal)),
            ]);
      // OpenStreetMap does not hold every postal code; the text search finds addresses with it.
      if (!settled.some((result) => result.status === 'fulfilled' && result.value.length > 0)) {
        settled = await Promise.allSettled(urls.map(request));
      }
      const resultGroups = settled
        .filter(
          (result): result is PromiseFulfilledResult<SearchResult[]> =>
            result.status === 'fulfilled',
        )
        .map((result) => result.value);
      if (resultGroups.length === 0) {
        const failed = settled.find((result) => result.status === 'rejected');
        throw failed?.reason ?? new Error('Nominatim search returned no successful response.');
      }
      return {
        degraded: settled.some((result) => result.status === 'rejected'),
        results: mergeResults(resultGroups, query, query.limit, coverage),
        source: {
          datasetVersion,
          freshness: 'fresh',
          id: 'nominatim-self-hosted',
          updatedAt: now().toISOString(),
        },
      };
    },
  };
}

function coordinateDistanceMeters(
  left: { latitude: number; longitude: number },
  right: { latitude: number; longitude: number },
): number {
  const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
  const latitudeDelta = toRadians(right.latitude - left.latitude);
  const longitudeDelta = toRadians(right.longitude - left.longitude);
  const haversine =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(toRadians(left.latitude)) *
      Math.cos(toRadians(right.latitude)) *
      Math.sin(longitudeDelta / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.sqrt(haversine));
}

function resultMetadata(result: SearchResult): SearchResultMetadata {
  const existing = metadataByResult.get(result);
  if (existing !== undefined) return existing;
  const osmType = result.id.split(':')[1];
  const metadata: SearchResultMetadata = {
    location: searchLocation(result.name, result.label),
    ...(osmType === undefined ? {} : { osmType }),
    providerConfidence: result.confidence,
    ...(result.details?.category === undefined ? {} : { rawCategory: result.details.category }),
  };
  metadataByResult.set(result, metadata);
  return metadata;
}

function presentSearchResult(
  result: SearchResult,
  query: SearchQuery,
  qualifiers: SearchQualifiers | undefined,
  coverage: ServiceCoverage,
): SearchResult {
  const metadata = resultMetadata(result);
  const name = result.name.replace(/\s+#\d{2,}\s*$/u, '').trim();
  const label = metadata.location.subtitle === '' ? name : `${name}, ${metadata.location.subtitle}`;
  // "Vancouver, WA" names Vancouver exactly for the result that is in Washington, and for no other.
  const isQualified =
    qualifiers !== undefined &&
    (qualifiers.postalCode === undefined || qualifiers.postalCode === metadata.postalCode) &&
    (qualifiers.areaIds.size === 0 ||
      qualifiers.areaIds.has(coverage.areaForCoordinate(result.center)?.id ?? ''));
  const queries = isQualified ? [query.q, qualifiers.base] : [query.q];
  const relevance = (q: string) =>
    metadata.alternativeNames?.has(normalizeSearchText(q)) === true
      ? 0.98
      : searchNameConfidence(name, label, q, metadata.providerConfidence);
  const presented: SearchResult = {
    ...result,
    confidence:
      query.category !== undefined
        ? result.confidence
        : metadata.exactAlias === normalizeSearchText(query.q)
          ? 1
          : Math.max(...queries.map((q) => relevance(q))),
    ...(query.latitude === undefined || query.longitude === undefined
      ? {}
      : {
          distanceMeters: Math.round(
            coordinateDistanceMeters(
              { latitude: query.latitude, longitude: query.longitude },
              result.center,
            ),
          ),
        }),
    label,
    name,
  };
  metadataByResult.set(presented, metadata);
  return presented;
}

function placeKind(result: SearchResult): string | undefined {
  const metadata = resultMetadata(result);
  const category = metadata.rawCategory?.toLocaleLowerCase('en-CA');
  if (metadata.isEntrance === true && ['entrance', 'main', 'yes'].includes(category ?? ''))
    return undefined;
  if (category === undefined || OMITTED_PLACE_CATEGORIES[category] === true) return undefined;
  if (
    [
      'station',
      'train_station',
      'stop',
      'stop_position',
      'platform',
      'train station',
      'transit stop',
      'transit platform',
      'lrt station',
    ].includes(category)
  )
    return 'rail-station';
  if (category === 'wholesale' || category === 'warehouse store') return 'wholesale';
  if (category === 'cafe' || category === 'café') return 'cafe';
  return category;
}

function representativeQuality(result: SearchResult): number {
  const metadata = resultMetadata(result);
  const rawCategory = metadata.rawCategory?.toLocaleLowerCase('en-CA');
  const kind = placeKind(result);
  const completeStation =
    kind === 'rail-station' &&
    ['station', 'train_station', 'train station', 'lrt station'].includes(rawCategory ?? '');
  const geometry =
    result.id.startsWith('poi:') || result.id.startsWith('landmark:')
      ? 4 // Curated fixtures are established routing points, not derived polygon centroids.
      : ['way', 'relation', 'W', 'R'].includes(metadata.osmType ?? '')
        ? 3
        : 2;
  return (
    (metadata.isEntrance === true ? 10_000 : 0) +
    (completeStation ? 3_000 : kind === undefined ? 0 : 2_000) +
    (metadata.addressPoint === true ? 50 : 0) +
    (metadata.location.houseNumber === undefined ? 0 : 200) +
    (metadata.location.street === undefined ? 0 : 100) +
    geometry * 10 +
    metadata.providerConfidence
  );
}

function samePlace(left: SearchResult, right: SearchResult): boolean {
  if (left.id === right.id) return true;
  const leftMetadata = resultMetadata(left);
  const rightMetadata = resultMetadata(right);
  const leftLocation = leftMetadata.location;
  const rightLocation = rightMetadata.location;
  // A street's segments in one municipality are one destination, however long the street.
  if (
    left.category === 'street' &&
    right.category === 'street' &&
    canonicalSearchName(left.name) === canonicalSearchName(right.name) &&
    leftLocation.city !== undefined &&
    rightLocation.city !== undefined &&
    normalizeSearchText(leftLocation.city) === normalizeSearchText(rightLocation.city) &&
    // Kansas City, Missouri and Kansas City, Kansas share a border and street names.
    (leftLocation.region === undefined ||
      rightLocation.region === undefined ||
      leftLocation.region === rightLocation.region)
  )
    return true;
  const leftKind = placeKind(left);
  const rightKind = placeKind(right);
  const sameAddress =
    leftLocation.houseNumber !== undefined &&
    rightLocation.houseNumber !== undefined &&
    normalizeSearchText(leftLocation.houseNumber) ===
      normalizeSearchText(rightLocation.houseNumber) &&
    leftLocation.street !== undefined &&
    rightLocation.street !== undefined &&
    normalizeSearchText(leftLocation.street) === normalizeSearchText(rightLocation.street);
  // One civic address in one municipality, however many unnamed objects carry it.
  if (
    sameAddress &&
    leftMetadata.addressPoint !== undefined &&
    rightMetadata.addressPoint !== undefined &&
    leftLocation.city !== undefined &&
    rightLocation.city !== undefined &&
    normalizeSearchText(leftLocation.city) === normalizeSearchText(rightLocation.city)
  )
    return coordinateDistanceMeters(left.center, right.center) <= ADDRESSED_PLACE_RADIUS_METERS;
  const leftName = canonicalSearchName(left.name);
  const rightName = canonicalSearchName(right.name);
  const cityVariant =
    sameAddress &&
    (left.id.startsWith('poi:') ||
      left.id.startsWith('landmark:') ||
      right.id.startsWith('poi:') ||
      right.id.startsWith('landmark:')) &&
    ((leftLocation.city !== undefined &&
      leftName === `${normalizeSearchText(leftLocation.city)} ${rightName}`) ||
      (rightLocation.city !== undefined &&
        rightName === `${normalizeSearchText(rightLocation.city)} ${leftName}`));
  const stationVariant =
    leftKind === 'rail-station' &&
    rightKind === 'rail-station' &&
    leftName.replace(/ (?:lrt |train |railway )?station$/u, '') ===
      rightName.replace(/ (?:lrt |train |railway )?station$/u, '');
  const entranceVariant =
    (leftMetadata.isEntrance === true &&
      leftName.replace(/ (?:main )?entrance$/u, '') === rightName) ||
    (rightMetadata.isEntrance === true &&
      rightName.replace(/ (?:main )?entrance$/u, '') === leftName);
  if (leftName !== rightName && !cityVariant && !stationVariant && !entranceVariant) return false;
  if (
    leftLocation.houseNumber !== undefined &&
    rightLocation.houseNumber !== undefined &&
    normalizeSearchText(leftLocation.houseNumber) !== normalizeSearchText(rightLocation.houseNumber)
  )
    return false;
  if (
    leftLocation.unit !== undefined &&
    rightLocation.unit !== undefined &&
    normalizeSearchText(leftLocation.unit) !== normalizeSearchText(rightLocation.unit)
  )
    return false;
  if (leftKind !== undefined && rightKind !== undefined && leftKind !== rightKind) return false;
  if (
    !sameAddress &&
    !(leftKind === 'rail-station' && rightKind === 'rail-station') &&
    (leftLocation.houseNumber === undefined || rightLocation.houseNumber === undefined) &&
    leftLocation.street !== undefined &&
    rightLocation.street !== undefined &&
    normalizeSearchText(leftLocation.street) !== normalizeSearchText(rightLocation.street)
  )
    return false;
  // Only a tagged campus may bridge its large node/way/boundary coordinate spread. Different
  // civic addresses still veto merging, and all members must be mutually within this radius.
  const campus =
    (leftKind === 'university' &&
      (rightKind === 'university' || rightMetadata.rawCategory === 'administrative')) ||
    (rightKind === 'university' &&
      (leftKind === 'university' || leftMetadata.rawCategory === 'administrative'));
  const sameSource = left.id.split(':', 1)[0] === right.id.split(':', 1)[0];
  if (
    !campus &&
    leftKind !== 'rail-station' &&
    rightKind !== 'rail-station' &&
    leftMetadata.isEntrance !== true &&
    rightMetadata.isEntrance !== true &&
    sameSource &&
    (leftMetadata.osmType === rightMetadata.osmType ||
      (left.id.startsWith('calgary-business:') && !sameAddress))
  )
    return false;
  const radius = campus
    ? CAMPUS_DUPLICATE_RADIUS_METERS
    : sameAddress
      ? ADDRESSED_PLACE_RADIUS_METERS
      : DUPLICATE_RADIUS_METERS;
  return coordinateDistanceMeters(left.center, right.center) <= radius;
}

function mergeResults(
  resultGroups: SearchResult[][],
  query: SearchQuery,
  limit: number,
  coverage: ServiceCoverage,
): SearchResult[] {
  const clusters: { members: SearchResult[]; result: SearchResult }[] = [];
  const origin =
    query.latitude === undefined || query.longitude === undefined
      ? undefined
      : { latitude: query.latitude, longitude: query.longitude };
  for (const result of resultGroups.flat()) {
    if (!coverage.contains(result.center)) continue;
    const members = resultMetadata(result).members ?? [result];
    const cluster =
      clusters.find((existing) => existing.members.some((member) => member.id === result.id)) ??
      clusters.find((existing) =>
        existing.members.every((left) => members.every((right) => samePlace(left, right))),
      );
    if (cluster === undefined) {
      clusters.push({ members: [...members], result });
      continue;
    }
    const existing = cluster.result;
    const preferred =
      result.category === 'street' && existing.category === 'street' && origin !== undefined
        ? // The street row leads to the segment nearest the driver.
          coordinateDistanceMeters(origin, result.center) <
          coordinateDistanceMeters(origin, existing.center)
          ? result
          : existing
        : representativeQuality(result) > representativeQuality(existing)
          ? result
          : existing;
    const other = preferred === result ? existing : result;
    const details = { ...other.details, ...preferred.details };
    if (
      other.details?.address !== undefined &&
      (preferred.details?.address === undefined ||
        searchLocation(preferred.name, preferred.details.address).streetAddress === undefined)
    ) {
      details.address = other.details.address;
    }
    const description =
      (preferred.details === undefined
        ? undefined
        : descriptionsByDetails.get(preferred.details)) ??
      (other.details === undefined ? undefined : descriptionsByDetails.get(other.details));
    if (description !== undefined) descriptionsByDetails.set(details, description);
    const metadata = { ...resultMetadata(preferred) };
    const auxiliaryEntrance = metadata.isEntrance === true && placeKind(preferred) === undefined;
    if (auxiliaryEntrance && other.details?.category !== undefined) {
      details.category = other.details.category;
      const categoryDescription = descriptionsByDetails.get(other.details);
      if (categoryDescription === undefined) descriptionsByDetails.delete(details);
      else descriptionsByDetails.set(details, categoryDescription);
    }
    const otherMetadata = resultMetadata(other);
    if (metadata.exactAlias === undefined && otherMetadata.exactAlias !== undefined) {
      metadata.exactAlias = otherMetadata.exactAlias;
    }
    if (metadata.location.street === undefined && otherMetadata.location.street !== undefined) {
      metadata.location = otherMetadata.location;
    } else if (metadata.location.city === undefined && otherMetadata.location.city !== undefined) {
      const city = otherMetadata.location.city;
      metadata.location = {
        ...metadata.location,
        city,
        subtitle: [metadata.location.subtitle, city].filter(Boolean).join(', '),
      };
    }
    if (auxiliaryEntrance) {
      if (otherMetadata.rawCategory === undefined) delete metadata.rawCategory;
      else metadata.rawCategory = otherMetadata.rawCategory;
    } else if (metadata.rawCategory === undefined && otherMetadata.rawCategory !== undefined) {
      metadata.rawCategory = otherMetadata.rawCategory;
    }
    const merged: SearchResult = {
      ...preferred,
      ...(auxiliaryEntrance ? { name: other.name } : {}),
      ...(Object.keys(details).length === 0 ? {} : { details }),
    };
    metadataByResult.set(merged, metadata);
    // One ID is one entity, not several spatial anchors from differently aged snapshots.
    for (const member of members) {
      const index = cluster.members.findIndex((existingMember) => existingMember.id === member.id);
      const existingMember = cluster.members[index];
      if (existingMember === undefined) cluster.members.push(member);
      else if (representativeQuality(member) > representativeQuality(existingMember)) {
        cluster.members[index] = member;
      }
    }
    const representativeIndex = cluster.members.findIndex((member) => member.id === merged.id);
    if (representativeIndex !== -1) cluster.members[representativeIndex] = merged;
    metadata.members = cluster.members;
    cluster.result = merged;
  }
  const qualifiers =
    query.category === undefined ? searchQualifiers(query.q, coverage.areas) : undefined;
  const ranked = clusters.map(({ members, result }) => {
    resultMetadata(result).members = members;
    return presentSearchResult(result, query, qualifiers, coverage);
  });
  const counts = new Map<string, number>();
  for (const result of ranked) {
    const name = canonicalSearchName(result.name);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const wanted = canonicalSearchName(query.q);
  const brandQuery = (counts.get(wanted) ?? 0) > 1;
  if (brandQuery && query.category === undefined) {
    // For a brand, exact and prefix matches share a tier: the nearest branch/department wins,
    // not the source spelling or a warehouse hundreds of kilometres away.
    for (const result of ranked) {
      if (result.confidence === 0.98 || result.confidence === 0.94) result.confidence = 0.94;
    }
  }
  return ranked
    .sort((left, right) => {
      const distanceDelta =
        (left.distanceMeters ?? Number.POSITIVE_INFINITY) -
        (right.distanceMeters ?? Number.POSITIVE_INFINITY);
      const confidenceDelta = right.confidence - left.confidence;
      return (
        (query.sort === 'distance' || query.category !== undefined
          ? distanceDelta || confidenceDelta
          : confidenceDelta || distanceDelta) ||
        left.label.localeCompare(right.label, 'en-CA') ||
        left.id.localeCompare(right.id, 'en-CA')
      );
    })
    .slice(0, limit);
}

function matchesSearchCategory(result: SearchResult, query: SearchQuery): boolean {
  if (query.category === undefined) return true;
  const category = result.details?.category?.toLocaleLowerCase('en-CA');
  if (category === undefined) return false;
  return SEARCH_CATEGORY_TYPES[query.category].has(category);
}

function combinedSource(responses: SearchResponse[]): SearchResponse['source'] {
  const firstResponse = responses.at(0);
  if (
    firstResponse !== undefined &&
    responses.every(
      (response) =>
        response.source.id === firstResponse.source.id &&
        response.source.datasetVersion === firstResponse.source.datasetVersion,
    )
  ) {
    return firstResponse.source;
  }
  return {
    datasetVersion: responses
      .map((response) => `${response.source.id}:${response.source.datasetVersion}`)
      .join('+'),
    freshness: responses.some((response) => response.source.freshness === 'stale')
      ? 'stale'
      : responses.every((response) => response.source.freshness === 'static')
        ? 'static'
        : 'fresh',
    id: 'calgary-hybrid-search',
    updatedAt: new Date(
      Math.min(...responses.map((response) => Date.parse(response.source.updatedAt))),
    ).toISOString(),
  };
}

/**
 * Calgary's own sources answer around Calgary. Without an origin they also answer for a server
 * that covers Canada alone, as they do for every client released so far; a server that covers
 * more than Canada has no default city.
 */
function searchesCalgarySources(query: SearchQuery, coverage: ServiceCoverage): boolean {
  return query.latitude === undefined || query.longitude === undefined
    ? coverage.areas.every(({ countryCode }) => countryCode === 'CA')
    : isCalgarySearchCoordinate({ latitude: query.latitude, longitude: query.longitude });
}

export function createDevelopmentSearchProvider(
  fixtures: readonly SearchFixture[] = CALGARY_SEARCH_FIXTURES,
  photonProvider?: SearchProvider,
  coverage: ServiceCoverage = DEFAULT_SERVICE_COVERAGE,
): SearchProvider {
  const fixtureProvider = createFixtureSearchProvider(fixtures, coverage);
  const regionalProvider = photonProvider ?? createPhotonSearchProvider({ coverage });
  return {
    async search(query) {
      const useCalgarySources = searchesCalgarySources(query, coverage);
      const fixtureResponse = useCalgarySources
        ? await fixtureProvider.search(query)
        : {
            degraded: true,
            results: [],
            source: {
              datasetVersion: 'not-applicable',
              freshness: 'static' as const,
              id: 'regional-empty-fixtures',
              updatedAt: new Date(0).toISOString(),
            },
          };
      try {
        const photonResponse = await regionalProvider.search({
          ...query,
          includeDetails: query.includeDetails === true || query.category !== undefined,
          limit: Math.min(20, query.limit * 2),
        });
        return {
          degraded: true,
          results: mergeResults(
            [fixtureResponse.results, photonResponse.results].map((results) =>
              results.filter((result) => matchesSearchCategory(result, query)),
            ),
            query,
            query.limit,
            coverage,
          ).map(finalizeResultDetails),
          source: photonResponse.source,
        };
      } catch {
        return fixtureResponse;
      }
    },
  };
}

export function createProductionSearchProvider(
  fixtures: readonly SearchFixture[] = CALGARY_SEARCH_FIXTURES,
  productionProvider?: SearchProvider,
  calgaryProvider: SearchProvider | undefined = process.env.SEARCH_DATABASE_ENABLED !== '1'
    ? undefined
    : createPostgresCalgarySearchProvider(),
  coverage: ServiceCoverage = DEFAULT_SERVICE_COVERAGE,
): SearchProvider {
  const fixtureProvider = createFixtureSearchProvider(fixtures, coverage);
  const regionalProvider = productionProvider ?? createNominatimSearchProvider({ coverage });
  return {
    async isReady() {
      const providers = [
        regionalProvider,
        ...(calgaryProvider === undefined ? [] : [calgaryProvider]),
      ];
      const readiness = await Promise.all(
        providers.map((provider) => provider.isReady?.() ?? Promise.resolve(true)),
      );
      return readiness.every(Boolean);
    },
    async search(query) {
      const useCalgarySources = searchesCalgarySources(query, coverage);
      const fixtureResponse = useCalgarySources
        ? await fixtureProvider.search(query)
        : {
            degraded: true,
            results: [],
            source: {
              datasetVersion: 'not-applicable',
              freshness: 'static' as const,
              id: 'regional-empty-fixtures',
              updatedAt: new Date(0).toISOString(),
            },
          };
      const providerQuery = {
        ...query,
        includeDetails: query.includeDetails === true || query.category !== undefined,
        limit: Math.min(20, query.limit * 2),
      };
      const providerQueryWithoutCategory = { ...providerQuery };
      delete providerQueryWithoutCategory.category;
      const productionQueries: SearchQuery[] = [
        ...(query.category === undefined
          ? placeSearchQueryVariants(query.q).map((q) => ({ ...providerQuery, q }))
          : [providerQuery]),
        ...(query.category === 'grocery' && useCalgarySources
          ? ['Safeway', 'Sobeys', 'Calgary Co-op'].map((q) => ({
              ...providerQueryWithoutCategory,
              q,
            }))
          : []),
      ];
      // A street named without its direction ("rue Sainte-Catherine") is also looked up nearby
      // with each direction, keeping only that exact street: Nominatim never returns the
      // directional street once same-named streets elsewhere match the whole query.
      const nearbyStreetQueries =
        query.category === undefined &&
        query.latitude !== undefined &&
        query.longitude !== undefined &&
        coverage.contains({ latitude: query.latitude, longitude: query.longitude })
          ? streetDirectionVariants(
              query.q,
              coverage.areaForCoordinate({ latitude: query.latitude, longitude: query.longitude })
                ?.countryCode,
            )
          : [];
      const settled = await Promise.allSettled([
        ...productionQueries.map((productionQuery) => regionalProvider.search(productionQuery)),
        ...nearbyStreetQueries.map(async (q) => {
          const response = await regionalProvider.search(
            { ...providerQuery, q },
            { nearbyOnly: true },
          );
          const street = normalizeSearchText(q);
          return {
            ...response,
            results: response.results.filter(({ name }) => normalizeSearchText(name) === street),
          };
        }),
        ...(calgaryProvider === undefined || query.category !== undefined || !useCalgarySources
          ? []
          : [calgaryProvider.search(providerQuery)]),
      ]);
      const responses = settled
        .filter(
          (result): result is PromiseFulfilledResult<SearchResponse> =>
            result.status === 'fulfilled',
        )
        .map((result) => result.value);
      if (responses.length === 0) {
        return fixtureResponse;
      }
      return {
        degraded:
          settled.some((result) => result.status === 'rejected') ||
          responses.some((response) => response.degraded),
        results: mergeResults(
          [fixtureResponse.results, ...responses.map((response) => response.results)].map(
            (results) => results.filter((result) => matchesSearchCategory(result, query)),
          ),
          query,
          query.limit,
          coverage,
        ).map(finalizeResultDetails),
        source:
          useCalgarySources || responses[0] === undefined
            ? combinedSource(responses)
            : responses[0].source,
      };
    },
  };
}
