import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  createServiceCoverage,
  LOCAL_OVERLAY_AREAS,
  overlaysForCoordinate,
  parseServiceAreaIds,
  provinceForCoordinate,
  provinceRegistry,
  provinceTimeZone,
  registeredServiceAreas,
  ServiceAreaSchema,
} from '../src/index.js';
import { fixtureValue } from './fixture-value.js';
import cityFixture from './fixtures/north-america-cities.json' with { type: 'json' };

const { cities } = cityFixture;
const cityAt = (id: string) => fixtureValue(cities.find((city) => city.id === id)).coordinate;
const northAmerica = createServiceCoverage(parseServiceAreaIds('north-america'));

describe('North American registry', () => {
  it('registers 13 provinces and territories, 50 states with DC, and 32 Mexican states', () => {
    expect(registeredServiceAreas('CA')).toHaveLength(13);
    expect(registeredServiceAreas('US')).toHaveLength(51);
    expect(registeredServiceAreas('MX')).toHaveLength(32);
    const areas = registeredServiceAreas();
    expect(new Set(areas.map(({ id }) => id)).size).toBe(96);
    expect(
      new Set(areas.map(({ countryCode, provinceCode }) => `${countryCode}-${provinceCode}`)).size,
    ).toBe(96);
    for (const area of areas) {
      expect(ServiceAreaSchema.safeParse(area).error, area.id).toBeUndefined();
    }
  });

  it('matches the list the graph and search builders read', () => {
    // infra/compose/coverage-areas.tsv: the shell scripts' copy of the registry, in its order.
    const rows = readFileSync(
      new URL('../../../infra/compose/coverage-areas.tsv', import.meta.url),
      'utf8',
    )
      .split('\n')
      .filter((line) => line !== '' && !line.startsWith('#'))
      .map((line) => line.split('\t').slice(0, 3));
    expect(rows).toEqual(
      registeredServiceAreas().map(({ countryCode, id, provinceCode }) => [
        id,
        countryCode,
        provinceCode,
      ]),
    );
  });

  it.each(cities)('places $displayName in $serviceAreaId', (city) => {
    const found = provinceForCoordinate(city.coordinate);
    expect(found?.area).toMatchObject({
      countryCode: city.countryCode,
      id: city.serviceAreaId,
      provinceCode: city.provinceCode,
    });
    expect(provinceTimeZone(city.coordinate) ?? null).toBe(city.timeZone);
    expect(northAmerica.areaForCoordinate(city.coordinate)?.id).toBe(city.serviceAreaId);
  });

  it.each([
    ['El Paso', 31.7587, -106.4869, 'texas'],
    ['Ciudad Juárez', 31.7387, -106.487, 'chihuahua'],
    ['San Ysidro', 32.552, -117.043, 'california'],
    ['Tijuana', 32.5317, -117.0194, 'baja-california'],
    ['Laredo', 27.506, -99.507, 'texas'],
    ['Nuevo Laredo', 27.4763, -99.5164, 'tamaulipas'],
    ['Washington', 38.8951, -77.0364, 'district-of-columbia'],
    ['Honolulu', 21.3045, -157.8557, 'hawaii'],
    ['Key West', 24.5548, -81.8021, 'florida'],
    ['Cozumel', 20.5083, -86.9458, 'quintana-roo'],
    ['Belize City', 17.4951, -88.1833, null],
    ['Havana', 23.1353, -82.359, null],
    ['Guatemala City', 14.6222, -90.5185, null],
    ['Nassau', 25.0783, -77.3383, null],
  ])('puts %s on the right side of its border', (_name, latitude, longitude, id) => {
    expect(provinceForCoordinate({ latitude, longitude })?.area.id ?? null).toBe(id);
    expect(northAmerica.contains({ latitude, longitude })).toBe(id !== null);
  });

  it('gives every area a probe inside it and a real time zone', () => {
    for (const { area, readinessProbe, timeZones } of provinceRegistry()) {
      expect(provinceForCoordinate(readinessProbe)?.area.id).toBe(area.id);
      for (const { timeZone } of timeZones) {
        expect(() => new Intl.DateTimeFormat('en', { timeZone }), timeZone).not.toThrow();
      }
    }
  });
});

describe('North American declarations', () => {
  it.each([
    ['north-america', 'north-america', 'Canada, the United States and Mexico'],
    ['united-states', 'united-states', 'United States'],
    ['mexico', 'mexico', 'Mexico'],
    ['united-states,canada', 'canada-united-states', 'Canada and the United States'],
    ['canada,washington', 'canada-washington', 'Canada and Washington'],
    ['texas,california', 'california-texas', 'California and Texas'],
  ])('names %s', (value, id, displayName) => {
    expect(createServiceCoverage(parseServiceAreaIds(value))).toMatchObject({ displayName, id });
  });

  it('never calls most of a country the whole country', () => {
    const states = parseServiceAreaIds('united-states').filter((id) => id !== 'hawaii');
    expect(createServiceCoverage(states).displayName).toBe('parts of the United States');
  });

  it('refuses an area named both alone and by its country', () => {
    expect(() => createServiceCoverage(parseServiceAreaIds('canada,alberta'))).toThrow(
      /declared twice/,
    );
  });

  it('joins the three countries by road, and only through declared areas', () => {
    expect(
      northAmerica.disconnectedAreas([
        cityAt('calgary'),
        cityAt('new-york'),
        cityAt('mexico-city'),
      ]),
    ).toBeUndefined();
    const honolulu = { latitude: 21.3045, longitude: -157.8557 };
    expect(northAmerica.disconnectedAreas([cityAt('seattle'), honolulu])?.to.id).toBe('hawaii');
    const apart = createServiceCoverage(['new-york', 'california']);
    expect(apart.disconnectedAreas([cityAt('new-york'), cityAt('los-angeles')])).toBeDefined();
    const coast = createServiceCoverage(['british-columbia', 'washington']);
    expect(coast.disconnectedAreas([cityAt('vancouver'), cityAt('seattle')])).toBeUndefined();
  });
});

describe('regional overlay scoping', () => {
  const overlayIds = (coordinate: { latitude: number; longitude: number }) =>
    overlaysForCoordinate(coordinate).map(({ id }) => id);

  it('gives cameras and road events only to the cities that have them', () => {
    expect(
      Object.fromEntries(cities.map(({ coordinate, id }) => [id, overlayIds(coordinate)])),
    ).toEqual({
      austin: [],
      calgary: ['calgary-ab', 'alberta-road-events'],
      chicago: [],
      'los-angeles': [],
      'mexico-city': [],
      miami: [],
      montreal: [],
      'new-york': [],
      seattle: [],
      toronto: ['toronto-on', 'ontario-road-events'],
      vancouver: ['british-columbia-road-events'],
    });
  });

  it('keeps Toronto cameras in the city and provincial feeds inside their province', () => {
    // Hamilton and Ottawa are in Ontario but not in Toronto's camera list.
    expect(overlayIds({ latitude: 43.2557, longitude: -79.8711 })).toEqual(['ontario-road-events']);
    expect(overlayIds({ latitude: 45.4236, longitude: -75.7009 })).toEqual(['ontario-road-events']);
    // Detroit, Buffalo and Gatineau lie inside Ontario's envelope, not inside Ontario.
    for (const [latitude, longitude] of [
      [42.3314, -83.0458],
      [42.8864, -78.8784],
      [45.43, -75.71],
    ] as const) {
      expect(overlayIds({ latitude, longitude })).toEqual([]);
    }
  });

  it('declares each overlay with a Canadian province and a box smaller than the country', () => {
    const canadian = new Set(registeredServiceAreas('CA').map(({ id }) => id));
    for (const { bounds, id, serviceAreaId } of LOCAL_OVERLAY_AREAS) {
      expect(canadian.has(serviceAreaId), id).toBe(true);
      expect(bounds.northEast.longitude - bounds.southWest.longitude, id).toBeLessThan(30);
    }
  });
});
