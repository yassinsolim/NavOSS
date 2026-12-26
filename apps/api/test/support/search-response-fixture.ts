import { readFileSync } from 'node:fs';
import {
  createServiceCoverage,
  registeredServiceAreas,
  SearchQuerySchema,
  SearchResponseSchema,
  type SearchResponse,
  type ServiceCoverage,
} from '@navoss/contracts';
import { z } from 'zod/v4';

import {
  createNominatimSearchProvider,
  createProductionSearchProvider,
  type SearchProvider,
} from '../../src/search-provider.js';

// These are unmodified, normalized provider results recorded through the deployed /v1/search.
// They are not raw Nominatim HTTP payloads, nor evidence of deployed province-wide coverage.
export const SEARCH_RESPONSE_RECORDING = z
  .object({
    recordedAt: z.string(),
    cases: z.array(
      z.object({
        query: SearchQuerySchema,
        response: SearchResponseSchema,
        status: z.literal(200),
      }),
    ),
  })
  .parse(
    JSON.parse(
      readFileSync(new URL('../fixtures/search-provider-responses.json', import.meta.url), 'utf8'),
    ),
  );

export type RecordedSearchCase = (typeof SEARCH_RESPONSE_RECORDING.cases)[number];

export function recordedSearchCase(q: string, latitude = 51.0447): RecordedSearchCase {
  const recorded = SEARCH_RESPONSE_RECORDING.cases.find(
    (entry) => entry.query.q === q && entry.query.latitude === latitude,
  );
  if (recorded === undefined) throw new Error('Missing public-place search recording.');
  return recorded;
}

export function createRecordedSearchProvider(recorded: RecordedSearchCase): SearchProvider {
  return createProductionSearchProvider(undefined, {
    search: () => Promise.resolve(recorded.response),
  });
}

const RecordedPhotonFeatureSchema = z.looseObject({
  geometry: z.object({
    coordinates: z.tuple([z.number(), z.number()]),
    type: z.literal('Point'),
  }),
  properties: z.looseObject({
    city: z.string().optional(),
    country: z.string().optional(),
    district: z.string().optional(),
    housenumber: z.string().optional(),
    name: z.string().optional(),
    osm_id: z.union([z.number(), z.string()]),
    osm_key: z.string().optional(),
    osm_type: z.string(),
    osm_value: z.string().optional(),
    postcode: z.string().optional(),
    state: z.string().optional(),
    street: z.string().optional(),
  }),
  type: z.literal('Feature'),
});

export const PHOTON_RESPONSE_RECORDING = z
  .object({
    cases: z.array(
      z.object({
        query: SearchQuerySchema,
        response: z.object({
          features: z.array(RecordedPhotonFeatureSchema),
          type: z.literal('FeatureCollection'),
        }),
        status: z.literal(200),
      }),
    ),
  })
  .parse(
    JSON.parse(
      readFileSync(new URL('../fixtures/photon-search-responses.json', import.meta.url), 'utf8'),
    ),
  );

export function recordedPhotonSearchCase(q: string) {
  const recorded = PHOTON_RESPONSE_RECORDING.cases.find((entry) => entry.query.q === q);
  if (recorded === undefined) throw new Error('Missing public-place Photon recording.');
  return recorded;
}

// An adapter *test vector*: these names, tags and coordinates come from the unmodified Photon
// recording above. It exercises Nominatim's documented class/type/address shape, without claiming
// that the deployed Nominatim returned these particular HTTP payloads.
export function nominatimShapeFromPhoton(feature: z.infer<typeof RecordedPhotonFeatureSchema>) {
  const { properties } = feature;
  const osmTypes: Record<string, string> = { N: 'node', W: 'way', R: 'relation' };
  const address: Record<string, string> = {};
  for (const [key, value] of Object.entries({
    city: properties.city,
    country: properties.country,
    house_number: properties.housenumber,
    postcode: properties.postcode,
    road: properties.street,
    state: properties.state,
    suburb: properties.district,
  })) {
    if (value !== undefined) address[key] = value;
  }
  return {
    address,
    class: properties.osm_key,
    display_name: [
      properties.name,
      properties.housenumber,
      properties.street,
      properties.district,
      properties.city,
      properties.state,
      properties.postcode,
      properties.country,
    ]
      .filter(Boolean)
      .join(', '),
    lat: String(feature.geometry.coordinates[1]),
    lon: String(feature.geometry.coordinates[0]),
    name: properties.name,
    osm_id: properties.osm_id,
    osm_type: osmTypes[properties.osm_type] ?? properties.osm_type,
    type: properties.osm_value,
  };
}

// Unmodified raw Nominatim responses (public instance), keyed by the exact URL the provider builds.
const CanadaNominatimRecordingSchema = z.object({
  cases: z.array(
    z.object({
      pools: z.array(z.object({ body: z.array(z.unknown()), url: z.string() })),
      query: SearchQuerySchema,
    }),
  ),
  endpoint: z.string(),
  recordedAt: z.string(),
});

export const CANADA_NOMINATIM_RECORDING = CanadaNominatimRecordingSchema.parse(
  JSON.parse(
    readFileSync(new URL('../fixtures/canada-search-nominatim.json', import.meta.url), 'utf8'),
  ),
);

export const CANADA_COVERAGE = createServiceCoverage(
  registeredServiceAreas('CA').map(({ id }) => id),
);

// The same for an 11-city sample of Canada, the United States and Mexico; see its `note`.
export const NORTH_AMERICA_NOMINATIM_RECORDING = CanadaNominatimRecordingSchema.parse(
  JSON.parse(
    readFileSync(
      new URL('../fixtures/north-america-search-nominatim.json', import.meta.url),
      'utf8',
    ),
  ),
);

export const NORTH_AMERICA_COVERAGE = createServiceCoverage(
  registeredServiceAreas().map(({ id }) => id),
);

export interface RecordedSearchRun {
  requestedUrls: string[];
  response: SearchResponse;
}

interface Origin {
  latitude: number;
  longitude: number;
}

/**
 * The production search pipeline (fixtures, Nominatim provider, merge and presentation) over the
 * recorded raw responses. A URL the recording does not hold fails that pool, as an outage would.
 */
async function searchRecorded(
  recording: z.infer<typeof CanadaNominatimRecordingSchema>,
  coverage: ServiceCoverage,
  q: string,
  origin: Origin,
): Promise<RecordedSearchRun> {
  const recorded = recording.cases.find(
    (entry) =>
      entry.query.q === q &&
      entry.query.latitude === origin.latitude &&
      entry.query.longitude === origin.longitude,
  );
  if (recorded === undefined) throw new Error(`Missing raw Nominatim recording for ${q}.`);
  // The Canadian recording predates `namedetails=1`, which only adds a field to each result.
  const poolKey = (url: string) => url.replace('&namedetails=1', '');
  const bodies = new Map(recorded.pools.map((pool) => [poolKey(pool.url), pool.body]));
  const requestedUrls: string[] = [];
  const nominatim = createNominatimSearchProvider({
    coverage,
    endpoint: 'https://nominatim.openstreetmap.org/',
    fetchImplementation: (input) => {
      const url = input instanceof Request ? input.url : String(input);
      requestedUrls.push(url);
      const body = bodies.get(poolKey(url));
      return Promise.resolve(
        body === undefined
          ? new Response('[]', { status: 404 })
          : new Response(JSON.stringify(body)),
      );
    },
  });
  const response = await createProductionSearchProvider(
    undefined,
    nominatim,
    undefined,
    coverage,
  ).search(
    SearchQuerySchema.parse({
      includeDetails: true,
      latitude: origin.latitude,
      limit: 20,
      longitude: origin.longitude,
      q,
      sort: 'relevance',
    }),
  );
  return { requestedUrls, response };
}

export function searchRecordedCanada(q: string, origin: Origin): Promise<RecordedSearchRun> {
  return searchRecorded(CANADA_NOMINATIM_RECORDING, CANADA_COVERAGE, q, origin);
}

export function searchRecordedNorthAmerica(q: string, origin: Origin): Promise<RecordedSearchRun> {
  return searchRecorded(NORTH_AMERICA_NOMINATIM_RECORDING, NORTH_AMERICA_COVERAGE, q, origin);
}
