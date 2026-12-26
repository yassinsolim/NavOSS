import {
  createServiceCoverage,
  DEFAULT_SERVICE_AREA_IDS,
  NORTH_AMERICA_COVERAGE_ID,
  parseServiceAreaIds,
  serviceAreaGroup,
  type ServiceCoverage,
} from '@navoss/contracts';

/** The deployed Alberta+BC coverage, used when `NAVOSS_SERVICE_AREAS` is not set. */
export const DEFAULT_SERVICE_COVERAGE: ServiceCoverage =
  createServiceCoverage(DEFAULT_SERVICE_AREA_IDS);

const DATASET_VERSION = /^([a-z][a-z0-9-]*)-geofabrik-\d{4}-\d{2}-\d{2}$/u;

/** Every id a dataset version may name, longest first so `new-mexico` is never read as `mexico`. */
function datasetRegionIds(): readonly string[] {
  return ['canada', 'united-states', 'mexico', NORTH_AMERICA_COVERAGE_ID]
    .flatMap((group) => [group, ...(serviceAreaGroup(group) ?? [])])
    .sort((left, right) => right.length - left.length);
}

/**
 * The areas a dataset region such as `alberta-british-columbia` or `canada-united-states` holds.
 * A name this server does not know holds nothing: no part of it is guessed at.
 */
function datasetAreas(region: string): ReadonlySet<string> {
  const known = datasetRegionIds();
  const areas = new Set<string>();
  let rest = region;
  while (rest !== '') {
    const id = known.find((candidate) => rest === candidate || rest.startsWith(`${candidate}-`));
    if (id === undefined) return new Set();
    for (const area of serviceAreaGroup(id) ?? [id]) areas.add(area);
    rest = rest.slice(id.length + 1);
  }
  return areas;
}

/**
 * The provinces and states this server declares, from `NAVOSS_SERVICE_AREAS` (comma-separated
 * registry ids, or `canada`, `united-states`, `mexico` or `north-america` for every area in them;
 * default `alberta,british-columbia`). It fails closed, refusing to start the API:
 *
 * - on an empty, unknown or repeated id; and
 * - with production search (`NOMINATIM_URL`), unless `NOMINATIM_DATASET_VERSION` is
 *   `<region>-geofabrik-<YYYY-MM-DD>` and `<region>` names every declared area, by its own id or
 *   its country's, so an area is never declared over a search index imported without it.
 *
 * Declaring fewer provinces than the data holds is allowed: requests outside the declared
 * provinces are refused and results outside them are dropped.
 */
export function serviceCoverageFromEnvironment(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): ServiceCoverage {
  const coverage = createServiceCoverage(parseServiceAreaIds(environment.NAVOSS_SERVICE_AREAS));
  if (environment.NOMINATIM_URL === undefined) return coverage;
  const datasetVersion = environment.NOMINATIM_DATASET_VERSION ?? '';
  const region = DATASET_VERSION.exec(datasetVersion)?.[1];
  if (region === undefined) {
    throw new Error(
      'NOMINATIM_DATASET_VERSION must be <region>-geofabrik-<YYYY-MM-DD> when NOMINATIM_URL is set.',
    );
  }
  const imported = datasetAreas(region);
  const missing = coverage.areas.filter(({ id }) => !imported.has(id));
  if (missing.length > 0) {
    throw new Error(
      `NOMINATIM_DATASET_VERSION ${datasetVersion} does not include ${missing
        .map(({ id }) => id)
        .join(', ')}; declare only provinces the search index was imported with.`,
    );
  }
  return coverage;
}
