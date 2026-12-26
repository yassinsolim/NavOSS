import { OFFLINE_CATALOG } from '@navoss/contracts';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../modules/navoss-navigation/index.js', () => ({ default: {} }));

import type { NativeOfflineRegion } from '../modules/navoss-navigation/index.js';
import {
  offlineBrowseControls,
  offlineRegionSections,
  offlineRegionsSummary,
  updatableRegions,
} from '../src/features/offline/offline-catalog.js';

const region = (
  id: string,
  name: string,
  overrides: Partial<NativeOfflineRegion> = {},
): NativeOfflineRegion => ({
  attribution: [],
  bounds: [-114.9, 50.4, -113.1, 51.6],
  downloadBytes: 345_958_168,
  id,
  name,
  state: 'not-downloaded',
  updateAvailable: false,
  ...overrides,
});
const installed = (updateAvailable = false): Partial<NativeOfflineRegion> => ({
  installedVersion: '2026-11-11-v1-abcdef012345',
  state: 'installed',
  updateAvailable,
});

/** What production publishes today. */
const published = [
  region('calgary', 'Calgary, Airdrie, Cochrane & Okotoks'),
  region('alberta', 'All Alberta'),
];
const catalog = [
  ...published,
  region('ontario', 'Ontario'),
  region('greater-toronto', 'Greater Toronto and Hamilton'),
  region('montreal', 'Montréal'),
  region('quebec', 'Québec'),
  region('texas', 'Texas'),
  region('new-york-city', 'New York City'),
  region('northeast-corridor', 'Northeast Corridor'),
  region('detroit', 'Detroit and Windsor'),
];
const ids = (country: 'all' | 'CA' | 'US', query = '', regions = catalog) =>
  offlineRegionSections(regions, { country, query }).flatMap((section) =>
    section.regions.map(({ id }) => id),
  );

describe('offline region browsing', () => {
  it('leaves a short list as it is: one section, server order, no controls', () => {
    expect(offlineBrowseControls(published)).toEqual({ countries: [], search: false });
    expect(offlineRegionSections(published, { country: 'all', query: '' })).toEqual([
      { id: 'all', regions: published, title: 'Regions' },
    ]);
    expect(offlineRegionSections([], { country: 'all', query: '' })).toEqual([]);
  });

  it('offers a country filter only when both countries are published', () => {
    expect(offlineBrowseControls(catalog)).toEqual({ countries: ['CA', 'US'], search: true });
    const canadian = OFFLINE_CATALOG.filter(({ areas }) =>
      areas.every((area) => area === 'alberta' || area === 'british-columbia'),
    ).map(({ id }) => region(id, id));
    expect(canadian.length).toBeGreaterThan(8);
    expect(offlineBrowseControls(canadian)).toEqual({ countries: [], search: true });
  });

  it('groups cities before larger areas, by name', () => {
    expect(
      offlineRegionSections(catalog, { country: 'all', query: '' }).map(({ regions, title }) => [
        title,
        regions.map(({ id }) => id),
      ]),
    ).toEqual([
      ['Cities', ['calgary', 'detroit', 'greater-toronto', 'montreal', 'new-york-city']],
      ['Larger areas', ['alberta', 'northeast-corridor', 'ontario', 'quebec', 'texas']],
    ]);
  });

  it('filters by country and keeps a region that crosses the border in both', () => {
    expect(ids('US')).toEqual(['detroit', 'new-york-city', 'northeast-corridor', 'texas']);
    expect(ids('CA')).toContain('detroit');
    expect(ids('CA')).not.toContain('texas');
  });

  it('finds regions by place, province, state code and name without accents', () => {
    expect(ids('all', 'montreal')).toEqual(['montreal', 'quebec']);
    expect(ids('all', 'NY')).toEqual(['new-york-city', 'northeast-corridor']);
    expect(ids('all', 'dallas')).toEqual(['texas']);
    expect(ids('CA', 'dallas')).toEqual([]);
    expect(ids('all', 'guadalajara')).toEqual([]);
  });

  it('lists what is on the device first, and does not move a region while it downloads', () => {
    const regions = catalog.map((item) => {
      if (item.id === 'texas') return { ...item, ...installed() };
      if (item.id === 'montreal') return { ...item, state: 'downloading' as const };
      return item;
    });
    const sections = offlineRegionSections(regions, { country: 'all', query: '' });
    expect(sections[0]).toMatchObject({ id: 'device', regions: [{ id: 'texas' }] });
    expect(sections[1]?.regions.map(({ id }) => id)).toContain('montreal');
    // Updating keeps the installed region among the installed ones.
    const updating = regions.map((item) =>
      item.id === 'texas' ? { ...item, state: 'downloading' as const } : item,
    );
    expect(offlineRegionSections(updating, { country: 'all', query: '' })[0]?.id).toBe('device');
  });

  it('still lists a region newer than this build, under its published name', () => {
    const regions = [...catalog, region('baja-california', 'Baja California')];
    expect(offlineRegionSections(regions, { country: 'all', query: 'baja' })).toMatchObject([
      { id: 'other', regions: [{ id: 'baja-california' }] },
    ]);
    // Its country is unknown here, so a country filter does not claim it.
    expect(ids('US', '', regions)).not.toContain('baja-california');
  });
});

describe('several downloads at once', () => {
  it('sums up what is installed, downloading and out of date', () => {
    expect(offlineRegionsSummary(catalog)).toBeUndefined();
    expect(offlineRegionsSummary([region('texas', 'Texas', installed())])).toBe(
      '1 region on this device',
    );
    expect(
      offlineRegionsSummary([
        region('texas', 'Texas', installed(true)),
        region('ontario', 'Ontario', installed(true)),
        region('quebec', 'Québec', { state: 'queued' }),
        region('montreal', 'Montréal', { state: 'downloading' }),
        region('calgary', 'Calgary', { state: 'paused' }),
      ]),
    ).toBe('2 regions on this device · 2 downloading · 2 updates available');
  });

  it('updates only regions that can be updated now', () => {
    const regions = [
      region('texas', 'Texas', installed(true)),
      region('ontario', 'Ontario', installed()),
      region('quebec', 'Québec', { ...installed(true), state: 'downloading' }),
    ];
    expect(updatableRegions(regions, true).map(({ id }) => id)).toEqual(['texas']);
    expect(updatableRegions(regions, false)).toEqual([]);
  });
});
