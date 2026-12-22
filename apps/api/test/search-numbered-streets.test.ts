import { describe, expect, it } from 'vitest';

import { searchLocation } from '../src/search-presentation.js';
import {
  createNominatimSearchProvider,
  createProductionSearchProvider,
} from '../src/search-provider.js';

const METERS_PER_DEGREE = 111_195;

/** The same restaurant mapped twice in OpenStreetMap: as a point and as its building. */
async function searchTwiceMapped(options: {
  buildingNumber?: string;
  metersApart: number;
  road: string;
}): Promise<string[]> {
  const row = (osmType: string, latitude: number, houseNumber?: string) => ({
    address: {
      city: 'Calgary',
      ...(houseNumber === undefined ? {} : { house_number: houseNumber }),
      road: options.road,
      state: 'Alberta',
    },
    category: 'amenity',
    display_name: [
      'Test Pizza',
      ...(houseNumber === undefined ? [] : [houseNumber]),
      options.road,
      'Calgary',
      'Alberta',
      'Canada',
    ].join(', '),
    lat: String(latitude),
    lon: '-114.079',
    name: 'Test Pizza',
    osm_id: 1,
    osm_type: osmType,
    type: 'restaurant',
  });
  const payload = [
    row('node', 51.0378),
    row('way', 51.0378 + options.metersApart / METERS_PER_DEGREE, options.buildingNumber),
  ];
  const provider = createProductionSearchProvider(
    [],
    createNominatimSearchProvider({
      endpoint: 'http://recorded-nominatim.test/',
      fetchImplementation: () => Promise.resolve(new Response(JSON.stringify(payload))),
    }),
  );
  const response = await provider.search({ limit: 5, q: 'Test Pizza' });
  return response.results.map(({ label }) => label);
}

describe('places on numbered streets', () => {
  it.each(['Kensington Road NW', '17 Avenue SW', '4 Street SW'])(
    'shows one row on %s when only one of the two objects has a house number',
    async (road) => {
      await expect(
        searchTwiceMapped({ buildingNumber: '618', metersApart: 11, road }),
      ).resolves.toEqual([`Test Pizza, 618 ${road}, Calgary`]);
    },
  );

  it.each(['Kensington Road NW', '17 Avenue SW'])(
    'keeps two branches 200 m apart on %s when neither has a house number',
    async (road) => {
      await expect(searchTwiceMapped({ metersApart: 200, road })).resolves.toHaveLength(2);
    },
  );

  it.each([
    ['17 Avenue SW', undefined, '17 Avenue SW'],
    ['4 Street', undefined, '4 Street'],
    ['618 17 Avenue SW', '618', '17 Avenue SW'],
    // Toronto's "Avenue Road" and Montréal's "rue St-Denis" only start like a street type.
    ['100 Avenue Road', '100', 'Avenue Road'],
    ['100 St-Denis', '100', 'St-Denis'],
  ])('reads "%s" as house number %s on %s', (address, houseNumber, street) => {
    const location = searchLocation('Test Pizza', `Test Pizza, ${address}, Calgary`);
    expect(location.houseNumber).toBe(houseNumber);
    expect(location.street).toBe(street);
    expect(location.subtitle).toBe(`${address}, Calgary`);
  });

  it('keeps the unit apart from the numbered street', () => {
    const location = searchLocation('Test Pizza', '', { road: '#101 17 Avenue SW' });
    expect(location).toMatchObject({ street: '17 Avenue SW', unit: '101' });
    expect(location.houseNumber).toBeUndefined();
  });
});
