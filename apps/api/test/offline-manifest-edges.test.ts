import { describe, expect, it } from 'vitest';

import {
  createManifest,
  type BuiltRegion,
  type BuiltResources,
  type GraphIdentity,
} from '../../../infra/offline/manifest.mjs';
import fixture from '../../../infra/offline/test/manifest-fixture.json' with { type: 'json' };
import type { OfflineBundleManifest } from '../../../packages/contracts/src/offline-bundle.js';
import { validateManifest } from '../../../infra/offline/tools.mjs';

const data = { dataDate: '2026-11-11', osmTimestamp: '2026-11-11T21:22:47Z' };
const SHA = (digit: string) => digit.repeat(64);
const artifact = (digit: string, byteSize: number) => ({ byteSize, sha256: SHA(digit) });
const graph: GraphIdentity = {
  graphId: SHA('a'),
  dataDate: data.dataDate,
  routingEngineVersion: '3.9.1',
  tileFormat: 'valhalla-gph',
  tileFormatVersion: '3.9.1',
  speedProfileSha256: SHA('b'),
};
const resources: BuiltResources = {
  key: 'test',
  directory: '/unused',
  file: artifact('f', 1000),
  unpackedByteSize: 5000,
};

const builtRegion = (id: string, name: string, shaDigit: string): BuiltRegion => {
  const fixtureRegion = fixture.regions[0];
  if (fixtureRegion === undefined) throw new Error('Missing region fixture');
  // The JSON import widens the fixture's literal types; the fixture is validated below.
  const region = validateManifest(fixture as unknown as OfflineBundleManifest).regions[0];
  if (!region) throw new Error('Fixture is not a valid manifest');
  return {
    feature: {
      type: 'Feature',
      geometry: region.polygon,
      properties: {
        id,
        name,
        bounds: region.bounds,
        overlapMeters: region.overlapMeters,
        bulk: false,
      },
    },
    key: id,
    directory: '/unused',
    files: {
      'maps.pmtiles': artifact(shaDigit, 1000),
      'routing.tar': artifact(shaDigit, 2000),
      'search.sqlite': artifact(shaDigit, 3000),
    },
    maps: { schemaVersion: '3.16.0', minZoom: 0, maxZoom: 14 },
  };
};

const generate = (baseUrl: string, ...regions: readonly BuiltRegion[]) =>
  createManifest(baseUrl, data, graph, [...regions], resources, '2026-11-12T12:00:00Z');

describe('manifest URL and ordering edges', () => {
  it('trims one trailing slash and keeps deeper base paths intact', () => {
    const slashed = generate('https://offline.example.test/', builtRegion('a', 'A', 'c'));
    const bare = generate('https://offline.example.test', builtRegion('a', 'A', 'c'));
    expect(slashed.bundleVersion).toBe(bare.bundleVersion);
    expect(bare.regions[0]?.artifacts.maps.url).toBe(
      `https://offline.example.test/${bare.bundleVersion}/regions/a/maps.pmtiles`,
    );
    const nested = generate('https://example.test/updates', builtRegion('a', 'A', 'c'));
    expect(nested.regions[0]?.artifacts.maps.url).toBe(
      `https://example.test/updates/${nested.bundleVersion}/regions/a/maps.pmtiles`,
    );
    expect(nested.regions[0]?.artifacts.resources.url).toBe(
      `https://example.test/updates/${nested.bundleVersion}/resources.tar.gz`,
    );
  });

  it('orders regions by identifier regardless of build order, under one bundle version', () => {
    const zealand = builtRegion('zealand', 'Zealand', 'c');
    const antrim = builtRegion('antrim', 'Antrim', 'd');
    const forward = generate('https://offline.example.test', zealand, antrim);
    const reverse = generate('https://offline.example.test', antrim, zealand);
    expect(forward.regions.map(({ id }) => id)).toEqual(['antrim', 'zealand']);
    // Only the order of the input changed; every artifact byte is the same.
    expect(reverse.bundleVersion).toBe(forward.bundleVersion);
    expect(reverse.regions.map(({ id }) => id)).toEqual(forward.regions.map(({ id }) => id));
  });

  it('derives the version from content, not from the generated timestamp or base URL path', () => {
    const regions = [builtRegion('a', 'A', 'c')];
    const at = (generatedAt: string) =>
      createManifest('https://offline.example.test', data, graph, regions, resources, generatedAt)
        .bundleVersion;
    expect(at('2026-11-12T12:00:00Z')).toBe(at('2027-01-01T00:00:00Z'));
    expect(at('2026-11-12T12:00:00Z')).toMatch(/^2026-11-11-v1-[0-9a-f]{12}$/u);
  });
});
