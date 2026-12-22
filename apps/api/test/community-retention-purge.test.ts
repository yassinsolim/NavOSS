import { createHash } from 'node:crypto';

import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { createCommunityReportService } from '../src/community-reports.js';
import { MIGRATIONS } from '../src/migrations.js';

const PRIVATE_DETAIL = 'Key (key_hash)=(\\x0011) is still referenced';

function communityService(fails: (sql: string) => boolean) {
  const purged: string[] = [];
  const failures: string[][] = [];
  const pool = {
    end: () => Promise.resolve(),
    query: (sql: string) => {
      if (sql.includes('to_regclass')) return Promise.resolve({ rows: [{ present: true }] });
      if (sql.includes('SELECT id, checksum')) {
        return Promise.resolve({
          rows: MIGRATIONS.map((migration) => ({
            checksum: createHash('sha256').update(migration.sql).digest('hex'),
            id: migration.id,
          })),
        });
      }
      if (fails(sql)) {
        return Promise.reject(Object.assign(new Error(PRIVATE_DETAIL), { code: '57014' }));
      }
      purged.push(sql.replace(/\s+/g, ' '));
      return Promise.resolve({ rowCount: 0, rows: [] });
    },
  } as unknown as Pool;
  const service = createCommunityReportService({
    attestationMode: 'enforce',
    installationSecret: Buffer.alloc(32, 7),
    isInCoverage: () => true,
    onPurgeFailure: (codes) => failures.push(codes),
    pool,
    publication: 'attested',
    verifier: undefined,
  });
  return { failures, purged, service };
}

describe('community report retention purge', () => {
  it('reports a failed scheduled purge by code, never by message', async () => {
    const { failures, service } = communityService((sql) => sql.includes('community_reports'));
    service.start();
    await vi.waitFor(() => {
      expect(failures).toEqual([['57014']]);
    });
    expect(JSON.stringify(failures)).not.toContain('key_hash');
    await service.close();
  });

  it('still forgets positions and inactive installations when deleting reports fails', async () => {
    const { purged, service } = communityService((sql) => sql.includes('community_reports'));
    await expect(service.purgeExpired()).rejects.toThrow('Community retention purge failed');
    expect(purged).toEqual([
      expect.stringContaining('DELETE FROM community_challenges'),
      expect.stringContaining('SET last_write_position = NULL'),
      expect.stringContaining('DELETE FROM community_installations'),
    ]);
    await service.close();
  });

  it('says nothing about a purge that shutdown interrupted', async () => {
    const { failures, service } = communityService(() => true);
    service.start();
    await service.close();
    // Started after the interrupted purge, so that one has settled once this one has.
    await expect(service.purgeExpired()).rejects.toThrow();
    expect(failures).toEqual([]);
  });
});
