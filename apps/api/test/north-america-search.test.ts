import { describe, expect, it, vi } from 'vitest';
import {
  createServiceCoverage,
  registeredServiceAreas,
  SearchQuerySchema,
  SearchResponseSchema,
} from '@navoss/contracts';

import {
  createNominatimSearchProvider,
  createProductionSearchProvider,
  type SearchProvider,
} from '../src/search-provider.js';
import { postalCodeQuery, searchQualifiers } from '../src/search-region.js';
import { streetDirectionVariants } from '../src/search-text.js';
import {
  NORTH_AMERICA_COVERAGE,
  NORTH_AMERICA_NOMINATIM_RECORDING,
  searchRecordedNorthAmerica,
} from './support/search-response-fixture.js';

const ALL = new Set(['CA', 'US', 'MX']);
const EVERY_AREA = registeredServiceAreas();

async function search(q: string) {
  const recorded = NORTH_AMERICA_NOMINATIM_RECORDING.cases.find(({ query }) => query.q === q);
  const { latitude, longitude } = recorded?.query ?? {};
  if (latitude === undefined || longitude === undefined) throw new Error(`No recording for ${q}.`);
  const run = await searchRecordedNorthAmerica(q, { latitude, longitude });
  expect(SearchResponseSchema.parse(run.response)).toEqual(run.response);
  return { ...run, labels: run.response.results.map(({ label }) => label) };
}

describe('postal code queries', () => {
  it('normalises Canadian codes, ZIP, ZIP+4 and Mexican codes to the countries that use them', () => {
    expect(postalCodeQuery(' t2p-2m7 ', ALL)).toEqual({ countries: ['CA'], postalCode: 'T2P 2M7' });
    expect(postalCodeQuery('H2Y1C6', ALL)?.postalCode).toBe('H2Y 1C6');
    // Five digits are a ZIP code and a código postal; four more digits are only a ZIP+4.
    expect(postalCodeQuery('06600', ALL)).toEqual({ countries: ['US', 'MX'], postalCode: '06600' });
    expect(postalCodeQuery('94103-1234', ALL)).toEqual({ countries: ['US'], postalCode: '94103' });
  });

  it('reads nothing as a postal code that is not one, or not one of a declared country', () => {
    for (const query of ['D2P 2M7', '1234', '123456', '90210 Main St', 'T2P', 'Route 66'])
      expect(postalCodeQuery(query, ALL), query).toBeUndefined();
    expect(postalCodeQuery('90210', new Set(['CA']))).toBeUndefined();
    expect(postalCodeQuery('T2P 2M7', new Set(['US']))).toBeUndefined();
  });

  it('finds a code by a structured lookup in its own countries, however it is typed', async () => {
    for (const [query, label, countries] of [
      ['90210', '90210, Los Angeles, California', 'us,mx'],
      ['33139-1234', '33139, Miami Beach, Florida', 'us'],
      ['M5V 3L9', 'M5V 3L9, Toronto, Ontario', 'ca'],
      ['06600', '06600, Mexico City', 'us,mx'],
    ] as const) {
      const { labels, requestedUrls, response } = await search(query);
      expect(labels[0], query).toBe(label);
      expect(response.results[0]?.confidence, query).toBeGreaterThan(0.9);
      expect(requestedUrls, query).toHaveLength(1);
      expect(new URL(requestedUrls[0] ?? '').searchParams.get('countrycodes')).toBe(countries);
    }
  });

  it('falls back to the text search when the code itself is not in the data', async () => {
    const requested: URL[] = [];
    const provider = createNominatimSearchProvider({
      coverage: NORTH_AMERICA_COVERAGE,
      endpoint: 'http://nominatim:8080/search',
      fetchImplementation: (input) => {
        requested.push(new URL(input instanceof Request ? input.url : String(input)));
        return Promise.resolve(Response.json([]));
      },
    });
    const response = await provider.search(SearchQuerySchema.parse({ q: 'T2P 2M7' }));
    expect(response.results).toEqual([]);
    expect(requested.map(({ searchParams }) => searchParams.get('postalcode'))).toEqual([
      'T2P 2M7',
      null,
    ]);
    expect(requested[1]?.searchParams.get('q')).toBe('T2P 2M7');
  });
});

describe('state and province qualifiers', () => {
  it('splits names, codes, everyday Mexican abbreviations, postal codes and countries', () => {
    const split = (query: string) => {
      const found = searchQualifiers(query, EVERY_AREA);
      return found && { ...found, areaIds: [...found.areaIds] };
    };
    expect(split('Vancouver, WA')).toEqual({ areaIds: ['washington'], base: 'Vancouver' });
    expect(split('Austin Texas USA')).toEqual({ areaIds: ['texas'], base: 'Austin' });
    expect(split('350 5th Ave, New York, NY 10118')).toEqual({
      areaIds: ['new-york'],
      base: '350 5th Ave New York',
      postalCode: '10118',
    });
    expect(split('Montréal QC H2Y 1C6')).toEqual({
      areaIds: ['quebec'],
      base: 'Montréal',
      postalCode: 'h2y1c6',
    });
    expect(split('Condesa, CDMX')?.areaIds).toEqual(['mexico-city']);
    expect(split('San José del Cabo, B.C.S.')?.areaIds).toEqual(['baja-california-sur']);
    expect(split('Santa Fe, New Mexico')).toEqual({ areaIds: ['new-mexico'], base: 'Santa Fe' });
    expect(split('Charleston, West Virginia')?.areaIds).toEqual(['west-virginia']);
    // British Columbia and Baja California share an abbreviation; both stay possible.
    expect(split('Rosarito BC')?.areaIds.sort()).toEqual(['baja-california', 'british-columbia']);
    expect(split('Costco')).toBeUndefined();
    expect(split('Washington')).toBeUndefined();
  });

  it('puts the named state first even when a same-named city is nearer', async () => {
    const [washington, britishColumbia] = await Promise.all([
      search('Vancouver, WA'),
      search('Vancouver, BC'),
    ]);
    expect(washington.labels[0]).toBe('Vancouver, Washington');
    expect(britishColumbia.labels[0]).toBe('Vancouver, British Columbia');
    expect((await search('Portland, ME')).labels[0]).toBe('Portland, Maine');
    expect((await search('London, ON')).labels[0]).toBe('London, Ontario');
  });

  it('never drops or lowers results outside the area an abbreviation could mean', async () => {
    // "NE" is Nebraska and a street direction.
    const calgary = {
      category: 'street',
      center: { latitude: 51.067, longitude: -114.05 },
      confidence: 0.9,
      id: 'nominatim:way:1',
      label: '16 Avenue NE, Calgary',
      name: '16 Avenue NE',
    } as const;
    const regional: SearchProvider = {
      search: () =>
        Promise.resolve({
          degraded: false,
          results: [calgary],
          source: {
            datasetVersion: '1',
            freshness: 'fresh',
            id: 'test',
            updatedAt: '2026-12-26T00:00:00Z',
          },
        }),
    };
    const query = SearchQuerySchema.parse({
      latitude: 51.05,
      longitude: -114.07,
      q: '16 Avenue NE',
    });
    const confidence = async (coverage = NORTH_AMERICA_COVERAGE) =>
      (await createProductionSearchProvider([], regional, undefined, coverage).search(query))
        .results[0]?.confidence;
    expect(await confidence()).toBe(await confidence(createServiceCoverage(['alberta'])));
  });
});

describe('streets and addresses outside Canada', () => {
  it('leads with the direction in the United States and ends with it in Mexico', () => {
    expect(streetDirectionVariants('Michigan Ave', 'US')).toEqual([
      'North Michigan Ave',
      'South Michigan Ave',
      'East Michigan Ave',
      'West Michigan Ave',
    ]);
    expect(streetDirectionVariants('100 Main St', 'US')[0]).toBe('100 North Main St');
    expect(streetDirectionVariants('5th Avenue', 'US')[0]).toBe('North 5th Avenue');
    for (const query of ['N Michigan Ave', '100 W 42nd St', 'Costco', 'Broadway'])
      expect(streetDirectionVariants(query, 'US'), query).toEqual([]);
    expect(streetDirectionVariants('Avenida Juárez', 'MX')).toContain('Avenida Juárez Poniente');
    expect(streetDirectionVariants('Calle 5 Sur', 'MX')).toEqual([]);
  });

  it("finds Chicago's directional avenue before the suburbs' plain ones", async () => {
    const { labels } = await search('Michigan Ave');
    expect(labels.slice(0, 2).sort()).toEqual([
      'North Michigan Avenue, Chicago, Illinois',
      'South Michigan Avenue, Chicago, Illinois',
    ]);
    expect(labels).toContain('Michigan Avenue, Evanston, Illinois');
  });

  it('labels an American address with its state and a Mexican one with the number last', async () => {
    expect((await search('1100 Congress Ave, Austin, TX')).labels[0]).toBe(
      '1100 Congress Avenue, Austin, Texas',
    );
    expect((await search('350 5th Ave, New York, NY 10118')).labels).toContain(
      'Empire State Building, 350 5th Avenue, New York',
    );
    const reforma = await search('Av. Paseo de la Reforma 222');
    expect(reforma.labels[0]).toContain('Avenida Paseo de la Reforma 222, Mexico City');
  });

  it('tells same-named towns apart by state, nearest first', async () => {
    const towns = (await search('Springfield')).response.results.filter(
      ({ category, name }) => category === 'neighborhood' && name === 'Springfield',
    );
    expect(towns[0]?.label).toBe('Springfield, Illinois');
    expect(new Set(towns.map(({ label }) => label)).size).toBe(towns.length);
  });

  it('matches French and Spanish names typed without accents, and local names', async () => {
    expect((await search('marche jean talon')).labels[0]).toMatch(/^Marché Jean-Talon.*Montreal$/u);
    const { response } = await search('Ciudad de Mexico');
    expect(response.results[0]).toMatchObject({ label: 'Mexico City', name: 'Mexico City' });
    expect(response.results[0]?.confidence).toBeGreaterThan(0.9);
  });
});

describe('no default city', () => {
  const searchCalgary = vi.fn<SearchProvider['search']>(() =>
    Promise.reject(new Error('Calgary sources must not be asked.')),
  );
  const calgary: SearchProvider = { search: searchCalgary };
  const regional: SearchProvider = {
    search: () =>
      Promise.resolve({
        degraded: false,
        results: [],
        source: {
          datasetVersion: '1',
          freshness: 'fresh',
          id: 'test',
          updatedAt: '2026-12-26T00:00:00Z',
        },
      }),
  };

  it.each([
    ['without a location', {}],
    ['in New York', { latitude: 40.7127, longitude: -74.006 }],
    ['in Mexico City', { latitude: 19.4326, longitude: -99.1332 }],
  ])('keeps Calgary sources and landmarks out of a search %s', async (_name, origin) => {
    const provider = createProductionSearchProvider(
      undefined,
      regional,
      calgary,
      NORTH_AMERICA_COVERAGE,
    );
    const response = await provider.search(
      SearchQuerySchema.parse({ ...origin, q: 'Calgary Tower' }),
    );
    expect(response).toMatchObject({ degraded: false, results: [] });
    expect(searchCalgary).not.toHaveBeenCalled();
  });
});
