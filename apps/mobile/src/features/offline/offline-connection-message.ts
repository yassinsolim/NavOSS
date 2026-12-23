import type { NativeOfflineRegion } from './offline-maps';

/** The "No connection" banner on the Offline maps screen: what still works depends on a download. */
export function offlineConnectionMessage(
  regions: readonly Pick<NativeOfflineRegion, 'installedVersion'>[],
): string {
  return regions.some((region) => region.installedVersion !== undefined)
    ? 'Downloaded regions are in use. Routes have no live traffic or closures.'
    : 'No region is downloaded, so search and new routes need a connection.';
}
