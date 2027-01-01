import {
  matchesOfflineRegion,
  offlineCatalogCountries,
  offlineCatalogEntry,
  type OfflineCountry,
} from '@navoss/contracts';

import type { NativeOfflineRegion } from '../../../modules/navoss-navigation';
import { regionActions } from './offline-copy';

/** Up to this many regions the list needs no search, filter or sections. */
const SHORT_LIST = 8;

export type OfflineCountryFilter = 'all' | OfflineCountry;

export interface OfflineRegionSection {
  id: 'all' | 'area' | 'city' | 'device' | 'other';
  regions: NativeOfflineRegion[];
  title: string;
}

/** What the driver can narrow the published regions by. Only what the server publishes counts. */
export function offlineBrowseControls(regions: readonly NativeOfflineRegion[]): {
  countries: OfflineCountry[];
  search: boolean;
} {
  if (regions.length <= SHORT_LIST) return { countries: [], search: false };
  const present = new Set(regions.flatMap(({ id }) => countriesOf(id)));
  const countries = (['CA', 'US'] as const).filter((country) => present.has(country));
  return { countries: countries.length > 1 ? countries : [], search: true };
}

/**
 * The regions that match, in the order they are shown: what is already on the device, then cities,
 * then larger areas. A region stays where it is while it downloads, so its row never moves from
 * under a finger. A region this build does not know is listed under its published name.
 */
export function offlineRegionSections(
  regions: readonly NativeOfflineRegion[],
  { country, query }: { country: OfflineCountryFilter; query: string },
): OfflineRegionSection[] {
  if (regions.length === 0) return [];
  if (!offlineBrowseControls(regions).search) {
    return [{ id: 'all', regions: [...regions], title: 'Regions' }];
  }
  const sections: OfflineRegionSection[] = [
    { id: 'device', regions: [], title: 'On this device' },
    { id: 'city', regions: [], title: 'Cities' },
    { id: 'area', regions: [], title: 'Larger areas' },
    { id: 'other', regions: [], title: 'Other regions' },
  ];
  for (const region of regions) {
    if (country !== 'all' && !countriesOf(region.id).includes(country)) continue;
    if (!matchesOfflineRegion(region, query)) continue;
    const section = sectionOf(region);
    sections.find(({ id }) => id === section)?.regions.push(region);
  }
  for (const section of sections) {
    section.regions.sort((first, second) => first.name.localeCompare(second.name));
  }
  return sections.filter((section) => section.regions.length > 0);
}

/** Regions with a newer version to download, for "Update all". */
export function updatableRegions(
  regions: readonly NativeOfflineRegion[],
  canDownload: boolean,
): NativeOfflineRegion[] {
  return regions.filter((region) => regionActions(region, canDownload).includes('update'));
}

/** One line for several regions at once: "3 regions on this device · 1 update available". */
export function offlineRegionsSummary(regions: readonly NativeOfflineRegion[]): string | undefined {
  const installed = regions.filter((region) => region.installedVersion !== undefined).length;
  const updates = regions.filter((region) => region.updateAvailable).length;
  const downloading = regions.filter(({ state }) => DOWNLOADING.has(state)).length;
  const parts = [
    installed > 0 &&
      `${String(installed)} ${installed === 1 ? 'region' : 'regions'} on this device`,
    downloading > 0 && `${String(downloading)} downloading`,
    updates > 0 && `${String(updates)} ${updates === 1 ? 'update' : 'updates'} available`,
  ].filter((part) => part !== false);
  return parts.length === 0 ? undefined : parts.join(' · ');
}

const DOWNLOADING: ReadonlySet<NativeOfflineRegion['state']> = new Set([
  'downloading',
  'installing',
  'queued',
  'verifying',
]);

function countriesOf(id: string): OfflineCountry[] {
  const entry = offlineCatalogEntry(id);
  return entry === undefined ? [] : offlineCatalogCountries(entry);
}

function sectionOf(region: NativeOfflineRegion): OfflineRegionSection['id'] {
  if (region.installedVersion !== undefined) return 'device';
  const entry = offlineCatalogEntry(region.id);
  if (entry === undefined) return 'other';
  return entry.kind === 'metro' ? 'city' : 'area';
}
