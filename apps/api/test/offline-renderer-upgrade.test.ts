import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it, vi } from 'vitest';

import { prepareRenderer } from '../../../infra/offline/verify/prepare.mjs';

let root: string | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  if (root !== undefined) await rm(root, { force: true, recursive: true });
});

it('downloads the newly locked renderer when the cache was completed for an older lock', async () => {
  root = await mkdtemp(join(tmpdir(), 'navoss-renderer-upgrade-'));
  const vendor = join(root, 'verify/vendor');
  await mkdir(vendor, { recursive: true });
  await writeFile(join(vendor, 'complete.json'), JSON.stringify({ files: {}, identity: 'older' }));
  await writeFile(join(vendor, 'maplibre-gl.tgz'), 'the archive the older lock named');
  const download = vi.fn<typeof fetch>().mockRejectedValue(new Error('no network in tests'));
  vi.stubGlobal('fetch', download);

  await expect(prepareRenderer(root)).rejects.toThrow('no network in tests');
  expect(download).toHaveBeenCalledTimes(1);
});
