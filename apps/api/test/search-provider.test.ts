import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SearchCategorySchema, SearchResponseSchema } from '@navoss/contracts';

import {
  buildNominatimSearchUrl,
  buildPhotonSearchUrl,
  createFixtureSearchProvider,
  createDevelopmentSearchProvider,
  createNominatimSearchProvider,
  createPhotonSearchProvider,
  createProductionSearchProvider,
  NOMINATIM_CATEGORY_QUERIES,
  SEARCH_CATEGORY_TYPES,
  type SearchProvider,
} from '../src/search-provider.js';
import { DEFAULT_SERVICE_COVERAGE } from '../src/service-coverage.js';

describe('Photon search provider', () => {
  it('builds a province-envelope, proximity-biased query', () => {
    const url = new URL(
      buildPhotonSearchUrl({
        latitude: 51.0447,
        limit: 8,
        longitude: -114.0719,
        q: 'University of Calgary',
      }),
    );

    expect(url.hostname).toBe('photon.komoot.io');
    expect(url.searchParams.get('bbox')).toBe(
      [
        DEFAULT_SERVICE_COVERAGE.bounds.southWest.longitude,
        DEFAULT_SERVICE_COVERAGE.bounds.southWest.latitude,
        DEFAULT_SERVICE_COVERAGE.bounds.northEast.longitude,
        DEFAULT_SERVICE_COVERAGE.bounds.northEast.latitude,
      ].join(','),
    );
    expect(url.searchParams.get('lat')).toBe('51.0447');
    expect(url.searchParams.get('lon')).toBe('-114.0719');
    expect(url.searchParams.get('q')).toBe('University of Calgary');
  });

  it('normalizes OSM addresses and POIs into NavOSS search results', async () => {
    const provider = createPhotonSearchProvider({
      fetchImplementation: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              features: [
                {
                  geometry: { coordinates: [-114.138805, 51.075054], type: 'Point' },
                  properties: {
                    city: 'Calgary',
                    country: 'Canada',
                    housenumber: '2500',
                    name: 'University of Calgary',
                    osm_id: 4_814_074,
                    osm_key: 'amenity',
                    osm_type: 'W',
                    postcode: 'T2N 1N4',
                    state: 'Alberta',
                    street: 'University Drive NW',
                    type: 'house',
                  },
                  type: 'Feature',
                },
              ],
              type: 'FeatureCollection',
            }),
            { status: 200 },
          ),
        ),
      now: () => new Date('2026-07-15T12:00:00Z'),
    });

    const response = await provider.search({ limit: 8, q: 'University of Calgary' });

    expect(response.results[0]).toMatchObject({
      category: 'address',
      center: { latitude: 51.075054, longitude: -114.138805 },
      label: 'University of Calgary, 2500 University Drive NW, Calgary',
      name: 'University of Calgary',
    });
    expect(response.source.id).toBe('photon-development');
  });

  it('falls back to deterministic fixtures when Photon is unavailable', async () => {
    const unavailableProvider: SearchProvider = {
      search: () => Promise.reject(new Error('offline')),
    };
    const provider = createDevelopmentSearchProvider(undefined, unavailableProvider);

    const response = await provider.search({ limit: 8, q: 'airport' });

    expect(response.results[0]?.id).toBe('poi:yyc-airport');
    expect(response.source.id).toBe('calgary-alpha-fixtures');
  });

  it('keeps major Calgary destinations ahead of ambiguous Photon results', async () => {
    const photonProvider: SearchProvider = {
      search: () =>
        Promise.resolve({
          degraded: true,
          results: [
            {
              category: 'neighborhood',
              center: { latitude: 51.1548141, longitude: -114.0645792 },
              confidence: 0.9,
              id: 'photon:wrong-result',
              label: 'Northpointe Shopping Centre, Calgary',
              name: 'Northpointe Shopping Centre',
            },
          ],
          source: {
            datasetVersion: 'openstreetmap-continuous',
            freshness: 'fresh',
            id: 'photon-development',
            updatedAt: '2026-07-19T12:00:00Z',
          },
        }),
    };
    const provider = createDevelopmentSearchProvider(undefined, photonProvider);

    const eastHills = await provider.search({ limit: 8, q: 'East Hills Shopping Centre' });
    const saddletowne = await provider.search({ limit: 8, q: 'Saddletowne LRT' });

    expect(eastHills.results[0]?.id).toBe('poi:east-hills-shopping-centre');
    expect(saddletowne.results[0]?.id).toBe('poi:saddletowne-lrt');
  });

  it('surfaces a concise detail category from osm_value when details are requested', async () => {
    const provider = createPhotonSearchProvider({
      fetchImplementation: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              features: [
                {
                  geometry: { coordinates: [-114.0719, 51.0447], type: 'Point' },
                  properties: {
                    name: 'Shell',
                    osm_id: 1,
                    osm_key: 'amenity',
                    osm_type: 'N',
                    osm_value: 'fuel',
                    type: 'house',
                  },
                  type: 'Feature',
                },
              ],
              type: 'FeatureCollection',
            }),
            { status: 200 },
          ),
        ),
      now: () => new Date('2026-07-15T12:00:00Z'),
    });

    const withDetails = await provider.search({ includeDetails: true, limit: 8, q: 'Shell' });
    const withoutDetails = await provider.search({ limit: 8, q: 'Shell' });

    expect(withDetails.results[0]?.details?.category).toBe('fuel');
    expect(withDetails.results[0]?.category).toBe('address');
    expect(withoutDetails.results[0]?.category).toBe('address');
    expect(withoutDetails.results[0]).not.toHaveProperty('details');
  });
});

describe('place description response boundary', () => {
  it('omits empty details when the only metadata was a placeholder', async () => {
    const source: SearchProvider = {
      search: () =>
        Promise.resolve({
          degraded: true,
          results: [
            {
              category: 'poi',
              center: { latitude: 51.0447, longitude: -114.0719 },
              confidence: 0.9,
              details: { category: 'yes' },
              id: 'photon:N:1',
              label: 'Example Place, Calgary',
              name: 'Example Place',
            },
          ],
          source: {
            id: 'photon-development',
            datasetVersion: 'test',
            freshness: 'fresh',
            updatedAt: '2026-09-07T00:00:00Z',
          },
        }),
    };
    const response = await createDevelopmentSearchProvider([], source).search({
      includeDetails: true,
      limit: 8,
      q: 'Example Place',
    });
    expect(response.results[0]).not.toHaveProperty('details');
    expect(() => SearchResponseSchema.parse(response)).not.toThrow();
  });
});

describe('Nominatim search provider', () => {
  it('builds a province-envelope production query', () => {
    const url = new URL(
      buildNominatimSearchUrl({ limit: 8, q: 'Calgary Tower' }, 'http://nominatim:8080/'),
    );

    expect(url.pathname).toBe('/search');
    expect(url.searchParams.get('bounded')).toBe('1');
    expect(url.searchParams.get('extratags')).toBe('1');
    expect(url.searchParams.get('format')).toBe('jsonv2');
    expect(url.searchParams.get('viewbox')).toBe(
      [
        DEFAULT_SERVICE_COVERAGE.bounds.southWest.longitude,
        DEFAULT_SERVICE_COVERAGE.bounds.northEast.latitude,
        DEFAULT_SERVICE_COVERAGE.bounds.northEast.longitude,
        DEFAULT_SERVICE_COVERAGE.bounds.southWest.latitude,
      ].join(','),
    );
  });

  it('uses Nominatim special phrases for typed category discovery', () => {
    for (const category of SearchCategorySchema.options) {
      const url = new URL(
        buildNominatimSearchUrl(
          {
            category,
            latitude: 51.045,
            limit: 20,
            longitude: -114.072,
            q: 'user-facing label',
          },
          'http://nominatim:8080/',
        ),
      );
      expect(url.searchParams.get('q')).toBe(NOMINATIM_CATEGORY_QUERIES[category]);
      expect(url.searchParams.get('viewbox')).toBe('-114.152,51.105,-113.992,50.985');
    }
  });

  it('keeps the checked-in phrase source aligned with every category allowlist', () => {
    const rows = readFileSync(
      resolve(process.cwd(), '../../infra/compose/nominatim-special-phrases.csv'),
      'utf8',
    )
      .trim()
      .split('\n')
      .slice(1)
      .map((row) => row.split(','));
    const mappedTypes = new Map<string, string[]>();
    for (const [phrase, , type] of rows) {
      if (phrase === undefined || type === undefined) continue;
      mappedTypes.set(phrase, [...(mappedTypes.get(phrase) ?? []), type]);
    }

    expect([...mappedTypes.keys()].sort()).toEqual([...SearchCategorySchema.options].sort());
    for (const category of SearchCategorySchema.options) {
      expect([...new Set(mappedTypes.get(category))].sort()).toEqual(
        [...SEARCH_CATEGORY_TYPES[category]].sort(),
      );
    }
  });

  it('merges concentric category searches before ranking exact distance', async () => {
    const requestedViewboxes: string[] = [];
    const result = (id: number, name: string, latitude: number, longitude: number) => ({
      addresstype: 'amenity',
      category: 'amenity',
      display_name: `${name}, Calgary, Alberta, Canada`,
      extratags: null,
      importance: 0.1,
      lat: String(latitude),
      lon: String(longitude),
      name,
      osm_id: id,
      osm_type: 'node',
      type: 'restaurant',
    });
    const provider = createNominatimSearchProvider({
      endpoint: 'http://nominatim:8080/',
      fetchImplementation: (input) => {
        const url =
          input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url);
        const viewbox = url.searchParams.get('viewbox') ?? '';
        requestedViewboxes.push(viewbox);
        const payload =
          viewbox === '-114.22,51.057,-114.19,51.033'
            ? [result(1, 'Nearby Kitchen', 51.039, -114.208)]
            : [result(2, 'Distant Dining', 51.063, -114.195)];
        return Promise.resolve(new Response(JSON.stringify(payload), { status: 200 }));
      },
    });

    const response = await provider.search({
      category: 'restaurant',
      includeDetails: true,
      latitude: 51.045,
      limit: 20,
      longitude: -114.205,
      q: 'restaurant',
      sort: 'distance',
    });

    expect(requestedViewboxes).toEqual([
      '-114.22,51.057,-114.19,51.033',
      '-114.245,51.075,-114.165,51.015',
      '-114.285,51.105,-114.125,50.985',
    ]);
    expect(response.results.map(({ name }) => name)).toEqual(['Nearby Kitchen', 'Distant Dining']);
    expect(response.results[0]?.distanceMeters).toBeLessThan(
      response.results[1]?.distanceMeters ?? 0,
    );
  });

  it('normalizes self-hosted results as production search', async () => {
    const provider = createNominatimSearchProvider({
      datasetVersion: 'alberta-2026-07-20',
      endpoint: 'http://nominatim:8080/',
      fetchImplementation: () =>
        Promise.resolve(
          new Response(
            JSON.stringify([
              {
                addresstype: 'attraction',
                category: 'tourism',
                display_name: 'Calgary Tower, 101 9 Avenue SW, Calgary, Alberta, Canada',
                extratags: {
                  'contact:phone': '+1 403 266 7171',
                  opening_hours: 'Mo-Su 10:00-21:00',
                  website: 'https://www.calgarytower.com',
                  wheelchair: 'yes',
                },
                importance: 0.8,
                lat: '51.04427',
                lon: '-114.06309',
                name: 'Calgary Tower',
                osm_id: 2_359_239_747,
                osm_type: 'node',
                type: 'attraction',
              },
            ]),
            { status: 200 },
          ),
        ),
      now: () => new Date('2026-07-20T12:00:00Z'),
    });

    const response = await provider.search({ includeDetails: true, limit: 8, q: 'Calgary Tower' });

    expect(response.degraded).toBe(false);
    expect(response.source).toEqual({
      datasetVersion: 'alberta-2026-07-20',
      freshness: 'fresh',
      id: 'nominatim-self-hosted',
      updatedAt: '2026-07-20T12:00:00.000Z',
    });
    expect(response.results[0]).toMatchObject({
      category: 'poi',
      center: { latitude: 51.04427, longitude: -114.06309 },
      details: {
        address: 'Calgary Tower, 101 9 Avenue SW, Calgary, Alberta, Canada',
        category: 'attraction',
        openingHours: 'Mo-Su 10:00-21:00',
        phone: '+1 403 266 7171',
        website: 'https://www.calgarytower.com',
        wheelchair: 'yes',
      },
      name: 'Calgary Tower',
    });
  });

  it('accepts null extra tags from self-hosted Nominatim', async () => {
    const provider = createNominatimSearchProvider({
      endpoint: 'http://nominatim:8080/',
      fetchImplementation: () =>
        Promise.resolve(
          new Response(
            JSON.stringify([
              {
                addresstype: 'amenity',
                category: 'amenity',
                display_name: 'Shell, Calgary, Alberta, Canada',
                extratags: null,
                importance: 0.4,
                lat: '51.041',
                lon: '-114.211',
                name: 'Shell',
                osm_id: 123,
                osm_type: 'node',
                type: 'fuel',
              },
            ]),
            { status: 200 },
          ),
        ),
    });

    const response = await provider.search({ limit: 8, q: 'Shell' });

    expect(response.degraded).toBe(false);
    expect(response.results[0]).toMatchObject({ name: 'Shell' });
  });

  it('falls back for unnamed features and omits empty optional details', async () => {
    const provider = createNominatimSearchProvider({
      endpoint: 'http://nominatim:8080/',
      fetchImplementation: () =>
        Promise.resolve(
          new Response(
            JSON.stringify([
              {
                addresstype: 'leisure',
                category: 'leisure',
                display_name: 'Aspen Woods Park, Calgary, Alberta, Canada',
                extratags: { opening_hours: '', phone: ' ', website: '', wheelchair: '' },
                importance: 0.1,
                lat: '51.045',
                lon: '-114.205',
                name: '',
                osm_id: 456,
                osm_type: 'way',
                type: 'park',
              },
            ]),
            { status: 200 },
          ),
        ),
    });

    const response = await provider.search({
      category: 'park',
      includeDetails: true,
      latitude: 51.045,
      limit: 8,
      longitude: -114.205,
      q: 'park',
      sort: 'distance',
    });

    expect(response.results[0]).toMatchObject({
      details: { address: 'Aspen Woods Park, Calgary, Alberta, Canada', category: 'park' },
      name: 'Aspen Woods Park',
    });
    expect(SearchResponseSchema.parse(response)).toEqual(response);
  });

  it('falls back to fixtures when self-hosted search is unavailable', async () => {
    const provider = createProductionSearchProvider(undefined, {
      search: () => Promise.reject(new Error('offline')),
    });

    const response = await provider.search({ limit: 8, q: 'airport' });

    expect(response.degraded).toBe(true);
    expect(response.results[0]?.id).toBe('poi:yyc-airport');
    expect(response.source.id).toBe('calgary-alpha-fixtures');
  });

  it('finds nothing for text without a letter or digit instead of matching every place', async () => {
    const search = vi.fn(() => Promise.reject(new Error('must not be asked')));
    const provider = createProductionSearchProvider(undefined, { search }, { search });

    for (const q of ['??', '.....', '🍕🍕', '— —']) {
      const response = await provider.search({ limit: 8, q });

      expect(response.results).toEqual([]);
      expect(response.degraded).toBe(false);
      expect(SearchResponseSchema.parse(response)).toEqual(response);
    }
    expect(search).not.toHaveBeenCalled();

    const fixturesOnly = await createFixtureSearchProvider().search({ limit: 8, q: '??' });
    expect(fixturesOnly.results).toEqual([]);
  });

  it('still answers a category search whose text has no letter or digit', async () => {
    const search = vi.fn(() => Promise.reject(new Error('offline')));
    const provider = createProductionSearchProvider(undefined, { search });

    const response = await provider.search({ category: 'fuel', limit: 8, q: '??' });

    expect(search).toHaveBeenCalled();
    expect(response.results).toEqual([]);
  });

  it('keeps the original result shape unless details are requested', async () => {
    const provider = createNominatimSearchProvider({
      endpoint: 'http://nominatim:8080/',
      fetchImplementation: () =>
        Promise.resolve(
          new Response(
            JSON.stringify([
              {
                display_name: 'Test Cafe, Calgary, Alberta',
                extratags: { phone: '+1 403 555 0100' },
                lat: '51.0447',
                lon: '-114.0719',
                name: 'Test Cafe',
                osm_id: 1,
                osm_type: 'node',
                type: 'cafe',
              },
            ]),
            { status: 200 },
          ),
        ),
    });

    const response = await provider.search({ includeDetails: false, limit: 8, q: 'Test Cafe' });

    expect(response.results[0]).not.toHaveProperty('details');
  });

  it('keeps open-data details when a higher-ranked local result is deduplicated', async () => {
    const nominatimProvider = {
      search: () =>
        Promise.resolve({
          degraded: false,
          results: [
            {
              category: 'poi' as const,
              center: { latitude: 51.04427, longitude: -114.06309 },
              confidence: 0.98,
              details: {
                address: '101 9 Avenue SW, Calgary, Alberta',
                openingHours: 'Mo-Su 10:00-21:00',
              },
              id: 'nominatim:node:2359239747',
              label: 'Calgary Tower, 101 9 Avenue SW, Calgary, Alberta',
              name: 'Calgary Tower',
            },
          ],
          source: {
            datasetVersion: 'alberta',
            freshness: 'fresh' as const,
            id: 'nominatim-self-hosted',
            updatedAt: '2026-07-20T12:00:00Z',
          },
        }),
    };
    const provider = createProductionSearchProvider(undefined, nominatimProvider);

    const response = await provider.search({ includeDetails: true, limit: 8, q: 'Calgary Tower' });

    expect(response.results[0]).toMatchObject({
      details: {
        address: '101 9 Avenue SW, Calgary, Alberta',
        openingHours: 'Mo-Su 10:00-21:00',
      },
      id: 'landmark:calgary-tower',
    });
  });

  it('enriches visible Calgary results with details found beyond the result limit', async () => {
    const source = {
      datasetVersion: 'test',
      freshness: 'fresh' as const,
      id: 'test',
      updatedAt: '2026-07-20T12:00:00Z',
    };
    const calgaryProvider = {
      search: () =>
        Promise.resolve({
          degraded: false,
          results: Array.from({ length: 8 }, (_, index) => ({
            category: 'poi' as const,
            center: { latitude: 51.0447 + index * 0.001, longitude: -114.0719 },
            confidence: 0.97,
            id: `calgary-business:${String(index)}`,
            label: `${index === 0 ? 'Test Cafe' : `Result ${String(index)}`}, Calgary, AB`,
            name: index === 0 ? 'Test Cafe' : `Result ${String(index)}`,
          })),
          source,
        }),
    };
    const nominatimProvider = {
      search: () =>
        Promise.resolve({
          degraded: false,
          results: [
            {
              category: 'poi' as const,
              center: { latitude: 51.0447, longitude: -114.0719 },
              confidence: 0.86,
              details: {
                openingHours: 'Mo-Su 07:00-20:00',
                phone: '+1 403 555 0100',
              },
              id: 'nominatim:node:1',
              label: 'Test Cafe, Calgary, Alberta',
              name: 'Test Cafe',
            },
          ],
          source,
        }),
    };
    const provider = createProductionSearchProvider([], nominatimProvider, calgaryProvider);

    const response = await provider.search({ includeDetails: true, limit: 8, q: 'Test Cafe' });

    expect(response.results).toHaveLength(8);
    expect(response.results.find((result) => result.id === 'calgary-business:0')).toMatchObject({
      details: {
        openingHours: 'Mo-Su 07:00-20:00',
        phone: '+1 403 555 0100',
      },
      id: 'calgary-business:0',
    });
  });

  it('ranks an exact official Calgary address above a nearby OSM substitute', async () => {
    const nominatimProvider = {
      search: () =>
        Promise.resolve({
          degraded: false,
          results: [
            {
              category: 'address' as const,
              center: { latitude: 51.0452, longitude: -114.058 },
              confidence: 0.55,
              id: 'nominatim:way:200',
              label: '750 Macleod Trail SE, Calgary, Alberta, Canada',
              name: '750 Macleod Trail SE',
            },
          ],
          source: {
            datasetVersion: 'alberta',
            freshness: 'fresh' as const,
            id: 'nominatim-self-hosted',
            updatedAt: '2026-07-20T12:00:00Z',
          },
        }),
    };
    const calgaryProvider = {
      search: () =>
        Promise.resolve({
          degraded: false,
          results: [
            {
              category: 'address' as const,
              center: { latitude: 51.04539715854496, longitude: -114.05792721246195 },
              confidence: 1,
              id: 'calgary-address:800',
              label: '800 Macleod Trail SE, Calgary, AB',
              name: '800 Macleod Trail SE',
            },
          ],
          source: {
            datasetVersion: 's8b3-j88p',
            freshness: 'fresh' as const,
            id: 'calgary-open-data-index',
            updatedAt: '2026-07-20T12:00:00Z',
          },
        }),
    };
    const provider = createProductionSearchProvider([], nominatimProvider, calgaryProvider);

    const response = await provider.search({ limit: 8, q: '800 Macleod Trail Southeast' });

    expect(response.results.map((result) => result.name)).toEqual([
      '800 Macleod Trail SE',
      '750 Macleod Trail SE',
    ]);
    expect(response.source.id).toBe('calgary-hybrid-search');
  });

  it('keeps distinct branches, cleans store numbers, and ranks equal matches by distance', async () => {
    const source = {
      datasetVersion: 'vdjc-pybd',
      freshness: 'fresh' as const,
      id: 'calgary-open-data-index',
      updatedAt: '2026-07-20T12:00:00Z',
    };
    const calgaryProvider = {
      search: () =>
        Promise.resolve({
          degraded: false,
          results: [
            {
              category: 'poi' as const,
              center: { latitude: 51.06, longitude: -114.09 },
              confidence: 0.99,
              id: 'calgary-business:1',
              label: 'Starbucks Coffee #22865, 555 8 Avenue SW, Calgary, AB',
              name: 'Starbucks Coffee #22865',
            },
            {
              category: 'poi' as const,
              center: { latitude: 51.045, longitude: -114.072 },
              confidence: 0.99,
              id: 'calgary-business:2',
              label: 'Starbucks Coffee #4412, 315 8 Avenue SW, Calgary, AB',
              name: 'Starbucks Coffee #4412',
            },
          ],
          source,
        }),
    };
    const provider = createProductionSearchProvider([], calgaryProvider);

    const response = await provider.search({
      latitude: 51.0447,
      limit: 8,
      longitude: -114.0719,
      q: 'Starbucks',
    });

    expect(response.results.map((result) => result.id)).toEqual([
      'calgary-business:2',
      'calgary-business:1',
    ]);
    expect(response.results[0]).toMatchObject({
      distanceMeters: 34,
      label: 'Starbucks Coffee, 315 8 Avenue SW, Calgary',
      name: 'Starbucks Coffee',
    });
    expect(response.results[1]?.distanceMeters).toBeGreaterThan(1_000);
  });

  it('ranks category matches by distance before confidence across providers', async () => {
    const source = {
      datasetVersion: 'category-test',
      freshness: 'fresh' as const,
      updatedAt: '2026-07-20T12:00:00Z',
    };
    const farHighConfidenceProvider: SearchProvider = {
      search: () =>
        Promise.resolve({
          degraded: false,
          results: [
            {
              category: 'poi' as const,
              center: { latitude: 51.15, longitude: -114.2 },
              confidence: 1,
              id: 'nominatim:far-restaurant',
              label: 'Restaurant, northwest Calgary',
              name: 'Restaurant',
            },
          ],
          source: { ...source, id: 'nominatim-self-hosted' },
        }),
    };
    const nearLowerConfidenceProvider: SearchProvider = {
      search: () =>
        Promise.resolve({
          degraded: false,
          results: [
            {
              category: 'poi' as const,
              center: { latitude: 51.045, longitude: -114.072 },
              confidence: 0.8,
              id: 'calgary-business:near-restaurant',
              label: 'Local Restaurant, downtown Calgary',
              name: 'Local Restaurant',
            },
          ],
          source: { ...source, id: 'calgary-open-data-index' },
        }),
    };
    const provider = createProductionSearchProvider(
      [],
      farHighConfidenceProvider,
      nearLowerConfidenceProvider,
    );

    const response = await provider.search({
      latitude: 51.0447,
      limit: 8,
      longitude: -114.0719,
      q: 'restaurant',
      sort: 'distance',
    });

    expect(response.results.map(({ id }) => id)).toEqual([
      'calgary-business:near-restaurant',
      'nominatim:far-restaurant',
    ]);
  });

  it('rejects cross-category leakage for every Explore filter', async () => {
    const source = {
      datasetVersion: 'category-allowlist-test',
      freshness: 'fresh' as const,
      id: 'nominatim-self-hosted',
      updatedAt: '2026-07-20T12:00:00Z',
    };

    for (const category of SearchCategorySchema.options) {
      const allowedType = SEARCH_CATEGORY_TYPES[category].values().next().value;
      expect(allowedType).toBeDefined();
      const productionProvider: SearchProvider = {
        search: () =>
          Promise.resolve({
            degraded: false,
            results: [
              {
                category: 'poi',
                center: { latitude: 51.045, longitude: -114.205 },
                confidence: 0.8,
                details: { category: allowedType ?? 'invalid' },
                id: `nominatim:allowed:${category}`,
                label: `Allowed ${category}, Calgary`,
                name: `Allowed ${category}`,
              },
              {
                category: 'poi',
                center: { latitude: 51.046, longitude: -114.205 },
                confidence: 1,
                details: { category: 'barber' },
                id: `nominatim:leak:${category}`,
                label: `Leaking barber for ${category}, Calgary`,
                name: `Leaking barber for ${category}`,
              },
            ],
            source,
          }),
      };
      const provider = createProductionSearchProvider([], productionProvider, undefined);

      const response = await provider.search({
        category,
        latitude: 51.045,
        limit: 8,
        longitude: -114.205,
        q: category,
        sort: 'distance',
      });

      expect(
        response.results.map(({ id }) => id),
        category,
      ).toEqual([`nominatim:allowed:${category}`]);
    }
  });

  it('keeps Calgary-only sources out of Kelowna-origin searches', async () => {
    let calgaryQueries = 0;
    const source = {
      datasetVersion: 'ab-bc',
      freshness: 'fresh' as const,
      id: 'nominatim-self-hosted',
      updatedAt: '2026-07-31T12:00:00Z',
    };
    const provider = createProductionSearchProvider(
      undefined,
      {
        search: () =>
          Promise.resolve({
            degraded: false,
            results: [
              {
                category: 'poi',
                center: { latitude: 49.888, longitude: -119.496 },
                confidence: 0.9,
                id: 'nominatim:kelowna-city-park',
                label: 'City Park, Kelowna, British Columbia',
                name: 'City Park',
              },
            ],
            source,
          }),
      },
      {
        search: () => {
          calgaryQueries += 1;
          return Promise.reject(new Error('Calgary provider must not run'));
        },
      },
    );

    const response = await provider.search({
      latitude: 49.888,
      limit: 8,
      longitude: -119.496,
      q: 'City Park',
      sort: 'distance',
    });

    expect(calgaryQueries).toBe(0);
    expect(response.results.map(({ id }) => id)).toEqual(['nominatim:kelowna-city-park']);
    expect(response.results.some(({ id }) => id.startsWith('poi:'))).toBe(false);
  });

  it('degrades to Nominatim when the Calgary index is unavailable', async () => {
    const source = {
      datasetVersion: 'alberta',
      freshness: 'fresh' as const,
      id: 'nominatim-self-hosted',
      updatedAt: '2026-07-20T12:00:00Z',
    };
    const nominatimProvider = {
      search: () =>
        Promise.resolve({
          degraded: false,
          results: [
            {
              category: 'landmark' as const,
              center: { latitude: 51.04427, longitude: -114.06309 },
              confidence: 0.98,
              id: 'nominatim:node:2359239747',
              label: 'Calgary Tower, Calgary, Alberta, Canada',
              name: 'Calgary Tower',
            },
          ],
          source,
        }),
    };
    const calgaryProvider = {
      search: () => Promise.reject(new Error('metadata unavailable')),
    };
    const provider = createProductionSearchProvider([], nominatimProvider, calgaryProvider);

    const response = await provider.search({ limit: 8, q: 'Calgary Tower' });

    expect(response.degraded).toBe(true);
    expect(response.results[0]?.id).toBe('nominatim:node:2359239747');
    expect(response.source.id).toBe('nominatim-self-hosted');
  });

  it('queries theatre aliases and keeps the best matching cinema result', async () => {
    const queries: string[] = [];
    const source = {
      datasetVersion: 'alberta',
      freshness: 'fresh' as const,
      id: 'nominatim-self-hosted',
      updatedAt: '2026-07-20T12:00:00Z',
    };
    const provider = createProductionSearchProvider([], {
      search: (query) => {
        queries.push(query.q);
        return Promise.resolve({
          degraded: false,
          results:
            query.q === 'theatre chinook'
              ? [
                  {
                    category: 'poi' as const,
                    center: { latitude: 50.997, longitude: -114.074 },
                    confidence: 0.86,
                    id: 'nominatim:node:2541877447',
                    label: 'Scotiabank Theatre Chinook, Calgary',
                    name: 'Scotiabank Theatre Chinook',
                  },
                ]
              : [],
          source,
        });
      },
    });

    const response = await provider.search({ limit: 8, q: 'cineplex chinook' });

    expect(queries).toEqual(['cineplex chinook', 'theatre chinook']);
    expect(response.results[0]?.name).toBe('Scotiabank Theatre Chinook');
  });

  it('uses typed OSM results and bypasses untyped businesses for category search', async () => {
    let calgarySearchCount = 0;
    let receivedQuery: unknown;
    const source = {
      datasetVersion: 'alberta',
      freshness: 'fresh' as const,
      id: 'nominatim-self-hosted',
      updatedAt: '2026-07-20T12:00:00Z',
    };
    const nominatimProvider = {
      search: (query: unknown) => {
        receivedQuery = query;
        return Promise.resolve({
          degraded: false,
          results: [
            {
              category: 'poi' as const,
              center: { latitude: 51.047, longitude: -114.07 },
              confidence: 0.9,
              details: { category: 'park' },
              id: 'nominatim:way:park',
              label: 'Memorial Park, Calgary',
              name: 'Memorial Park',
            },
            {
              category: 'poi' as const,
              center: { latitude: 51.046, longitude: -114.071 },
              confidence: 0.95,
              details: { category: 'restaurant' },
              id: 'nominatim:node:restaurant',
              label: 'Park Restaurant, Calgary',
              name: 'Park Restaurant',
            },
          ],
          source,
        });
      },
    };
    const calgaryProvider = {
      search: () => {
        calgarySearchCount += 1;
        return Promise.reject(new Error('Category search must not use untyped businesses.'));
      },
    };
    const provider = createProductionSearchProvider([], nominatimProvider, calgaryProvider);

    const response = await provider.search({ category: 'park', limit: 8, q: 'park' });

    expect(receivedQuery).toMatchObject({ category: 'park', includeDetails: true });
    expect(calgarySearchCount).toBe(0);
    expect(response.results.map(({ id }) => id)).toEqual(['nominatim:way:park']);
  });

  it('expands grocery discovery to major Calgary chains without admitting liquor stores', async () => {
    const queries: string[] = [];
    const source = {
      datasetVersion: 'alberta',
      freshness: 'fresh' as const,
      id: 'nominatim-self-hosted',
      updatedAt: '2026-07-20T12:00:00Z',
    };
    const result = (id: string, name: string, category: string) => ({
      category: 'poi' as const,
      center: { latitude: 51.045, longitude: -114.072 },
      confidence: 0.9,
      details: { category },
      id,
      label: `${name}, Calgary`,
      name,
    });
    const productionProvider = {
      search: (query: { q: string }) => {
        queries.push(query.q);
        const results =
          query.q === 'Safeway'
            ? [
                result('safeway', 'Safeway', 'supermarket'),
                result('safeway-liquor', 'Safeway Liquor', 'alcohol'),
              ]
            : query.q === 'Sobeys'
              ? [result('sobeys', 'Sobeys', 'supermarket')]
              : query.q === 'Calgary Co-op'
                ? [result('calgary-coop', 'Calgary Co-op', 'supermarket')]
                : [result('generic', 'Tops Supermarket', 'supermarket')];
        return Promise.resolve({ degraded: false, results, source });
      },
    };
    const provider = createProductionSearchProvider([], productionProvider);

    const response = await provider.search({ category: 'grocery', limit: 20, q: 'Groceries' });

    expect(queries).toEqual(['Groceries', 'Safeway', 'Sobeys', 'Calgary Co-op']);
    expect(new Set(response.results.map(({ name }) => name))).toEqual(
      new Set(['Tops Supermarket', 'Safeway', 'Sobeys', 'Calgary Co-op']),
    );
    expect(response.results.some(({ name }) => name.includes('Liquor'))).toBe(false);
    expect(response.source.id).toBe('nominatim-self-hosted');
  });

  it('turns a cuisine-tagged restaurant into a concise, factual detail category', async () => {
    const provider = createNominatimSearchProvider({
      endpoint: 'http://nominatim:8080/',
      fetchImplementation: () =>
        Promise.resolve(
          new Response(
            JSON.stringify([
              {
                addresstype: 'amenity',
                category: 'amenity',
                display_name: 'Trullo Trattoria, Calgary, Alberta, Canada',
                extratags: { cuisine: 'italian' },
                importance: 0.5,
                lat: '50.9717',
                lon: '-114.1202',
                name: 'Trullo Trattoria',
                osm_id: 6_334_181_056,
                osm_type: 'node',
                type: 'restaurant',
              },
            ]),
            { status: 200 },
          ),
        ),
    });
    const wrapped = createProductionSearchProvider([], provider);

    const response = await wrapped.search({ includeDetails: true, limit: 8, q: 'Trullo' });

    expect(response.results[0]?.details?.category).toBe('italian restaurant');
    expect(() => SearchResponseSchema.parse(response)).not.toThrow();
  });

  it('does not fabricate a cuisine when the tag is unsafe', async () => {
    const provider = createNominatimSearchProvider({
      endpoint: 'http://nominatim:8080/',
      fetchImplementation: () =>
        Promise.resolve(
          new Response(
            JSON.stringify([
              {
                addresstype: 'amenity',
                category: 'amenity',
                display_name: 'Odd Diner, Calgary, Alberta, Canada',
                extratags: { cuisine: '123;<script>' },
                importance: 0.5,
                lat: '50.9717',
                lon: '-114.1202',
                name: 'Odd Diner',
                osm_id: 1,
                osm_type: 'node',
                type: 'restaurant',
              },
            ]),
            { status: 200 },
          ),
        ),
    });
    const wrapped = createProductionSearchProvider([], provider);

    const response = await wrapped.search({ includeDetails: true, limit: 8, q: 'Odd Diner' });

    expect(response.results[0]?.details?.category).toBe('restaurant');
  });

  it('formats a plain raw tag into its concise browse-category label', async () => {
    const provider = createNominatimSearchProvider({
      endpoint: 'http://nominatim:8080/',
      fetchImplementation: () =>
        Promise.resolve(
          new Response(
            JSON.stringify([
              {
                addresstype: 'amenity',
                category: 'amenity',
                display_name: 'Shell, Calgary, Alberta, Canada',
                extratags: null,
                importance: 0.4,
                lat: '51.041',
                lon: '-114.211',
                name: 'Shell',
                osm_id: 123,
                osm_type: 'node',
                type: 'fuel',
              },
            ]),
            { status: 200 },
          ),
        ),
    });
    const wrapped = createProductionSearchProvider([], provider);

    const response = await wrapped.search({ includeDetails: true, limit: 8, q: 'Shell' });

    expect(response.results[0]?.details?.category).toBe('gas station');
  });

  it('keeps a dual-mapped raw tag (fast_food) matching both restaurant and takeout browsing', async () => {
    const fastFoodResult = (id: string, cuisine?: string) => ({
      addresstype: 'amenity',
      category: 'amenity',
      display_name: `${id}, Calgary, Alberta, Canada`,
      extratags: cuisine === undefined ? null : { cuisine },
      importance: 0.5,
      lat: '51.045',
      lon: '-114.07',
      name: id,
      osm_id: id,
      osm_type: 'node',
      type: 'fast_food',
    });
    const provider = createNominatimSearchProvider({
      endpoint: 'http://nominatim:8080/',
      fetchImplementation: () =>
        Promise.resolve(
          new Response(JSON.stringify([fastFoodResult('mexican-taco-hut', 'mexican')]), {
            status: 200,
          }),
        ),
    });
    const wrapped = createProductionSearchProvider([], provider);

    const asRestaurant = await wrapped.search({
      category: 'restaurant',
      limit: 8,
      q: 'taco hut',
    });
    const asTakeout = await wrapped.search({ category: 'takeout', limit: 8, q: 'taco hut' });

    expect(asRestaurant.results).toHaveLength(1);
    expect(asTakeout.results).toHaveLength(1);
    expect(asRestaurant.results[0]?.details?.category).toBe('mexican fast food');
    expect(asTakeout.results[0]?.details?.category).toBe('mexican fast food');
    expect(() => SearchResponseSchema.parse(asRestaurant)).not.toThrow();
  });

  it.each(['yes', 'unknown', 'point_of_interest', 'building'])(
    'omits the placeholder %s instead of showing a misleading place description',
    async (rawTag) => {
      const provider = createNominatimSearchProvider({
        endpoint: 'http://nominatim:8080/',
        fetchImplementation: () =>
          Promise.resolve(
            new Response(
              JSON.stringify([
                {
                  category: 'shop',
                  display_name: 'Example Place, Calgary',
                  lat: '51.045',
                  lon: '-114.07',
                  name: 'Example Place',
                  osm_id: 1,
                  osm_type: 'node',
                  type: rawTag,
                },
              ]),
            ),
          ),
      });
      const response = await createProductionSearchProvider([], provider).search({
        includeDetails: true,
        limit: 8,
        q: 'Example Place',
      });
      expect(response.results).toHaveLength(1);
      expect(response.results[0]?.details?.category).toBeUndefined();
      expect(response.results[0]?.name).toBe('Example Place');
      expect(() => SearchResponseSchema.parse(response)).not.toThrow();
    },
  );
});
