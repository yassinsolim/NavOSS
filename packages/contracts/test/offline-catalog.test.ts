import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  matchesOfflineRegion,
  OFFLINE_CATALOG,
  offlineCatalogCountries,
  offlineCatalogEntry,
  registeredServiceAreas,
} from '../src/index.js';
import { fixtureValue } from './fixture-value.js';

interface BuilderRegion {
  boundaries?: string[];
  bounds?: number[];
  id: string;
  kind?: 'metro' | 'region';
  name: string;
}

const builder = (path: string) =>
  JSON.parse(
    readFileSync(new URL(`../../../infra/offline/regions/${path}`, import.meta.url), 'utf8'),
  ) as unknown;
const { regions } = builder('definitions.json') as { regions: BuilderRegion[] };
const { packs } = builder('packs.json') as { packs: BuilderRegion[] };
const provinceWide: BuilderRegion[] = [
  { id: 'alberta', name: 'All Alberta' },
  { id: 'british-columbia', name: 'All British Columbia' },
];
const buildable = new Map(
  [...regions, ...provinceWide, ...packs].map((region) => [region.id, region]),
);
const matching = (query: string) =>
  [...buildable.values()]
    .filter((region) => matchesOfflineRegion(region, query))
    .map(({ id }) => id);

describe('offline region catalog', () => {
  it('describes every region the builder can make, and nothing else', () => {
    expect(OFFLINE_CATALOG.map(({ id }) => id).sort()).toEqual([...buildable.keys()].sort());
    // OfflineManifestSchema allows 64 regions in one manifest.
    expect(buildable.size).toBeLessThanOrEqual(64);
  });

  it('covers every province, territory and state with a region pack, as the builder cuts it', () => {
    const areas = [...registeredServiceAreas('CA'), ...registeredServiceAreas('US')];
    const covered = new Set<string>(
      OFFLINE_CATALOG.filter(({ kind }) => kind === 'region').flatMap((item) => item.areas),
    );
    expect(areas.map(({ id }) => id).filter((id) => !covered.has(id))).toEqual([]);
    for (const pack of packs) {
      const entry = fixtureValue(offlineCatalogEntry(pack.id));
      expect(entry.kind, pack.id).toBe(pack.kind);
      if (pack.boundaries !== undefined) {
        const cut = pack.boundaries.map((path) => path.slice(path.lastIndexOf('/') + 1));
        expect([...entry.areas].sort(), pack.id).toEqual(cut.sort());
      }
    }
  });

  it('places every city pack inside the provinces and states it names', () => {
    const byId = new Map(registeredServiceAreas().map((area) => [area.id, area.bounds]));
    for (const { bounds, id } of packs) {
      if (bounds === undefined) continue;
      const [west, south, east, north] = bounds as [number, number, number, number];
      for (const area of fixtureValue(offlineCatalogEntry(id)).areas) {
        const { northEast, southWest } = fixtureValue(byId.get(area));
        const overlaps =
          west < northEast.longitude &&
          east > southWest.longitude &&
          south < northEast.latitude &&
          north > southWest.latitude;
        expect(overlaps, `${id} in ${area}`).toBe(true);
      }
    }
  });

  it('knows which countries a region reaches', () => {
    const countries = (id: string) =>
      offlineCatalogCountries(fixtureValue(offlineCatalogEntry(id)));
    expect(countries('calgary')).toEqual(['CA']);
    expect(countries('texas')).toEqual(['US']);
    // Detroit's pack holds Windsor, Ontario.
    expect(countries('detroit')).toEqual(['US', 'CA']);
  });

  it('finds regions by name, place, province or state, and code, ignoring accents', () => {
    expect(matching('montreal')).toEqual(['quebec', 'montreal']);
    expect(matching('Québec')).toEqual(matching('quebec'));
    expect(matching('NYC')).toEqual(['new-york-city']);
    expect(matching('ny')).toEqual(['northeast-corridor', 'new-york-city']);
    expect(matching('TX')).toEqual(['texas', 'houston', 'dallas-fort-worth', 'austin-san-antonio']);
    expect(matching('miami')).toEqual(['southeast', 'south-florida']);
    expect(matching('st johns')).toEqual(['atlantic-canada']);
    expect(matching('  ')).toHaveLength(buildable.size);
    expect(matching('guadalajara')).toEqual([]);
  });

  it('still matches a region it does not know by the published name', () => {
    expect(matchesOfflineRegion({ id: 'puerto-rico', name: 'Puerto Rico' }, 'rico')).toBe(true);
    expect(offlineCatalogEntry('puerto-rico')).toBeUndefined();
  });
});
