import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import type { RegionFeature } from './tools.mjs';

/** r2-guard.mts turns hosting off above this; its test fails when the two differ. */
export const GUARD_STOP_BYTES = 5e9;

/** The extracts behind every region in regions.geojson, which predates the pack catalog. */
const PARTITION_EXTRACTS = [
  'north-america/canada/alberta',
  'north-america/canada/british-columbia',
];

export interface PackCatalog {
  measuredVersion: string;
  extracts: Record<string, { polySha256?: string; bytes: number }>;
  packs: {
    id: string;
    kind: 'region' | 'metro';
    boundaries?: string[];
    sourceBytes?: number;
  }[];
  /** Released packs whose source and download sizes are both known. */
  calibration: { id: string; sourceBytes: number; downloadBytes: number }[];
}

export async function readPackCatalog(path: string): Promise<PackCatalog> {
  return JSON.parse(await readFile(path, 'utf8')) as PackCatalog;
}

export interface BuildInputs {
  /** Names the input directory and the merged PBF. */
  label: string;
  /** Geofabrik paths, without a date. */
  extracts: string[];
  /** ISO 3166-2 suffixes whose admin areas the graph must hold. */
  adminCodes: string[];
  hybridCodes: string[];
}

/**
 * What one connected graph for these regions is built from. A selection inside Alberta and British
 * Columbia keeps the inputs it always had; any other selection gets a label of its own, so its
 * files never mix with another selection's.
 */
export function buildInputs(selected: RegionFeature[], areasTable: string): BuildInputs {
  const wanted = new Set(
    selected.flatMap((feature) => feature.properties.extracts ?? PARTITION_EXTRACTS),
  );
  // A country extract already holds its provinces.
  const extracts = [...wanted]
    .filter((path) => ![...wanted].some((other) => path.startsWith(`${other}/`)))
    .sort();
  const partition = extracts.join() === PARTITION_EXTRACTS.join();
  const adminCodes = areasTable
    .split('\n')
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => line.split('\t'))
    .filter(([, , , path]) =>
      extracts.some((extract) => path === extract || path?.startsWith(`${extract}/`)),
    )
    .map(([, , code]) => code!);
  return {
    label: partition
      ? 'alberta-british-columbia'
      : `packs-${createHash('sha256').update(extracts.join('\n')).digest('hex').slice(0, 12)}`,
    extracts,
    adminCodes,
    // The reviewed urban speed profile covers Alberta and Ontario only (prepare-valhalla-speeds.sh).
    hybridCodes: adminCodes.includes('ON') ? ['AB', 'ON'] : ['AB'],
  };
}

/** Container limits. The defaults are the Alberta and British Columbia ones, measured on a laptop. */
export function buildLimits(env: Record<string, string | undefined>) {
  const read = (name: string, fallback: number) => {
    const value = env[name];
    if (value === undefined || value === '') return fallback;
    if (!/^[1-9]\d{0,3}$/.test(value)) throw new Error(`${name} must be a whole number above zero`);
    return Number(value);
  };
  const mapsMemory = read('NAVOSS_OFFLINE_MAPS_MEMORY_GB', 6);
  if (mapsMemory < 3) throw new Error('NAVOSS_OFFLINE_MAPS_MEMORY_GB must be at least 3');
  return {
    graph: {
      cpus: read('NAVOSS_OFFLINE_GRAPH_CPUS', 2),
      memoryGb: read('NAVOSS_OFFLINE_GRAPH_MEMORY_GB', 3),
    },
    extract: { memoryGb: read('NAVOSS_OFFLINE_EXTRACT_MEMORY_GB', 2) },
    maps: {
      cpus: read('NAVOSS_OFFLINE_MAPS_CPUS', 6),
      memoryGb: mapsMemory,
      heapGb: mapsMemory - 2,
    },
  };
}

/** Free R2 storage (https://developers.cloudflare.com/r2/pricing/), in decimal gigabytes. */
const R2_FREE_BYTES = 10e9;

export interface PackEstimate {
  id: string;
  sourceBytes?: number;
  downloadBytes?: number;
}

/**
 * Download sizes before anything is built: a straight line through the released packs, from the
 * size of each pack's OpenStreetMap data. It plans storage; the app only ever shows the built size.
 */
export function estimatePacks(ids: string[], catalog: PackCatalog): PackEstimate[] {
  const [small, large] = [...catalog.calibration].sort((a, b) => a.sourceBytes - b.sourceBytes);
  if (!small || !large) throw new Error('Two released packs are needed to estimate sizes');
  const slope =
    (large.downloadBytes - small.downloadBytes) / (large.sourceBytes - small.sourceBytes);
  return ids.map((id) => {
    const released = catalog.calibration.find((pack) => pack.id === id);
    if (released) return { ...released };
    const pack = catalog.packs.find((candidate) => candidate.id === id);
    const sourceBytes =
      pack?.sourceBytes ??
      pack?.boundaries?.reduce((total, path) => total + catalog.extracts[path]!.bytes, 0);
    if (sourceBytes === undefined) return { id };
    return {
      id,
      sourceBytes,
      downloadBytes: Math.round(small.downloadBytes + slope * (sourceBytes - small.sourceBytes)),
    };
  });
}

export function estimateReport(ids: string[], catalog: PackCatalog): string {
  const estimates = estimatePacks(ids, catalog);
  const mb = (bytes?: number) =>
    bytes === undefined ? 'not measured' : `${Math.round(bytes / 1e6)} MB`;
  const total = estimates.reduce((sum, { downloadBytes }) => sum + (downloadBytes ?? 0), 0);
  const share = (bytes: number) =>
    `${(total / 1e9).toFixed(1)} GB of ${bytes / 1e9} GB (${Math.round((total / bytes) * 100)}%)`;
  return [
    'pack\tOSM data\testimated download',
    ...estimates.map(
      ({ id, sourceBytes, downloadBytes }) => `${id}\t${mb(sourceBytes)}\t${mb(downloadBytes)}`,
    ),
    '',
    `Hosting guard stops at: ${share(GUARD_STOP_BYTES)}`,
    `Free R2 storage: ${share(R2_FREE_BYTES)}`,
    'Two releases are stored during a seven-day grace period: plan for twice the total.',
    `Estimates from ${catalog.calibration.map(({ id }) => id).join(' and ')}; build a pack to know its size.`,
  ].join('\n');
}
