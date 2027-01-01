import { readFile } from 'node:fs/promises';

import { OfflineBundleManifestSchema, type OfflineBundleManifest } from '@navoss/contracts';
import { describe, expect, it } from 'vitest';

import { parseBuildOptions, readCatalog, selectRegions } from '../../../infra/offline/build.mjs';
import {
  buildInputs,
  buildLimits,
  estimatePacks,
  estimateReport,
  readPackCatalog,
} from '../../../infra/offline/packs.mjs';
import fixture from '../../../infra/offline/test/manifest-fixture.json' with { type: 'json' };

const repository = new URL('../../../', import.meta.url);
const areas = await readFile(new URL('infra/compose/coverage-areas.tsv', repository), 'utf8');
const regions = await readCatalog();
const packCatalog = await readPackCatalog(
  new URL('infra/offline/regions/packs.json', repository).pathname.replace(/^\/([A-Z]:)/, '$1'),
);
const inputsFor = (selection: string) => buildInputs(selectRegions(regions, selection), areas);

describe('offline region selection', () => {
  it('offers the Alberta and British Columbia regions and the North America packs together', () => {
    const ids = regions.map((region) => region.properties.id);
    expect(ids).toHaveLength(58);
    expect(ids).toEqual(expect.arrayContaining(['calgary', 'ontario', 'texas', 'midwest']));
  });

  it('keeps "all" meaning the eleven parts it always meant', () => {
    const all = selectRegions(regions, 'all').map((region) => region.properties.id);
    expect(all).toHaveLength(11);
    expect(all).not.toContain('alberta');
    expect(all).not.toContain('california');
  });

  it('refuses unknown and repeated regions', () => {
    expect(() => selectRegions(regions, 'calgary,atlantis')).toThrow('atlantis');
    expect(() => selectRegions(regions, 'texas,texas')).toThrow('Duplicate');
  });

  it('fits every region into one manifest the server will serve', () => {
    const [template] = fixture.regions;
    const manifest = OfflineBundleManifestSchema.parse({
      ...fixture,
      regions: regions.map(({ geometry, properties }) => ({
        ...template,
        bounds: properties.bounds,
        id: properties.id,
        name: properties.name,
        overlapMeters: properties.overlapMeters,
        polygon: geometry,
      })),
    }) satisfies OfflineBundleManifest;
    // offline-bundle-manifest.ts refuses files above 4 MiB.
    expect(Buffer.byteLength(JSON.stringify(manifest))).toBeLessThan(4 * 1024 * 1024);
  });
});

describe('offline build inputs', () => {
  it('leaves the Alberta and British Columbia build exactly as it was', () => {
    expect(inputsFor('calgary,alberta')).toEqual({
      adminCodes: ['AB', 'BC'],
      extracts: ['north-america/canada/alberta', 'north-america/canada/british-columbia'],
      hybridCodes: ['AB'],
      label: 'alberta-british-columbia',
    });
  });

  it('downloads only the states and provinces the packs touch', () => {
    expect(inputsFor('texas')).toMatchObject({
      adminCodes: ['TX'],
      extracts: ['north-america/us/texas'],
    });
    const detroit = inputsFor('detroit');
    expect(detroit.extracts).toEqual([
      'north-america/canada/ontario',
      'north-america/us/michigan',
      'north-america/us/ohio',
    ]);
    expect(detroit.adminCodes).toEqual(['ON', 'MI', 'OH']);
    expect(detroit.hybridCodes).toEqual(['AB', 'ON']);
    expect(detroit.label).not.toBe(inputsFor('texas').label);
  });

  it('does not merge a province with the country extract that already holds it', () => {
    const inputs = inputsFor('northern-canada,ontario');
    expect(inputs.extracts).toEqual(['north-america/canada']);
    expect(inputs.adminCodes).toHaveLength(13);
  });

  it('knows the size and boundary of every extract a pack is cut from', () => {
    const needed = new Set(regions.flatMap((region) => region.properties.extracts ?? []));
    for (const path of needed) expect(packCatalog.extracts[path]?.bytes, path).toBeGreaterThan(1e6);
  });
});

describe('offline build limits', () => {
  it('keeps the measured laptop limits by default and takes a workstation override', () => {
    expect(buildLimits({})).toEqual({
      extract: { memoryGb: 2 },
      graph: { cpus: 2, memoryGb: 3 },
      maps: { cpus: 6, heapGb: 4, memoryGb: 6 },
    });
    expect(
      buildLimits({ NAVOSS_OFFLINE_GRAPH_CPUS: '16', NAVOSS_OFFLINE_MAPS_MEMORY_GB: '32' }),
    ).toMatchObject({
      graph: { cpus: 16, memoryGb: 3 },
      maps: { heapGb: 30, memoryGb: 32 },
    });
  });

  it('refuses limits a container could not start with', () => {
    expect(() => buildLimits({ NAVOSS_OFFLINE_GRAPH_CPUS: '0' })).toThrow('GRAPH_CPUS');
    expect(() => buildLimits({ NAVOSS_OFFLINE_GRAPH_MEMORY_GB: '3g' })).toThrow('MEMORY_GB');
    expect(() => buildLimits({ NAVOSS_OFFLINE_MAPS_MEMORY_GB: '2' })).toThrow('at least 3');
  });
});

describe('offline storage estimate', () => {
  it('returns the released sizes for released packs and scales the others by their data', () => {
    const [calgary, alberta] = estimatePacks(['calgary', 'alberta'], packCatalog);
    expect(calgary?.downloadBytes).toBe(284_360_731);
    expect(alberta?.downloadBytes).toBe(1_106_214_181);
    const byId = new Map(
      estimatePacks(
        packCatalog.packs.map(({ id }) => id),
        packCatalog,
      ).map((item) => [item.id, item.downloadBytes ?? 0]),
    );
    expect(Math.min(...byId.values())).toBeGreaterThan(0);
    expect(byId.get('texas')).toBeGreaterThan(byId.get('houston') ?? Infinity);
    expect(byId.get('midwest')).toBeGreaterThan(byId.get('texas') ?? Infinity);
  });

  it('says what a selection costs against the guard and the free allowance', () => {
    expect(parseBuildOptions(['--estimate', '--regions', 'midwest'])).toMatchObject({
      estimate: true,
      regions: 'midwest',
    });
    const report = estimateReport(['calgary', 'alberta', 'edmonton'], packCatalog);
    expect(report).toContain('Hosting guard stops at: 1.4 GB of 5 GB (28%)');
    expect(report).toContain('Free R2 storage: 1.4 GB of 10 GB (14%)');
    // No size is made up for a region without a measured source.
    expect(report).toMatch(/^edmonton\tnot measured\tnot measured$/m);
  });
});
