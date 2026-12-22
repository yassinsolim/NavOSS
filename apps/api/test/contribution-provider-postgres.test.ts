import { randomBytes } from 'node:crypto';
import { EventEmitter, once } from 'node:events';

import { Pool } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BOUNDED_POOL_LIMITS } from '../src/bounded-pool.js';
import { createPostgresContributionProvider } from '../src/contribution-provider.js';
import { startFakePostgres, type FakePostgres } from './support/fake-postgres.js';

const DATABASE_URL =
  process.env.NAVOSS_TEST_DATABASE_URL ?? 'postgres://navoss:navoss@127.0.0.1:5441/navoss';

async function databaseAvailable(): Promise<boolean> {
  const probe = new Pool({
    connectionString: DATABASE_URL,
    connectionTimeoutMillis: 1_500,
    max: 1,
  });
  try {
    await probe.query('SELECT 1');
    return true;
  } catch {
    if (process.env.NAVOSS_REQUIRE_TEST_DATABASE === '1')
      throw new Error('Test database required.');
    return false;
  } finally {
    await probe.end().catch(() => undefined);
  }
}

const available = await databaseAvailable();

const request = {
  createdAt: '2026-07-30T23:00:00.000Z',
  description: 'The place entrance is on the wrong side.',
  draftId: 'draft-1',
  type: 'place-correction' as const,
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('contribution provider with a failing database', () => {
  let database: FakePostgres | undefined;

  const providerFor = (port: number) => {
    vi.stubEnv('PGHOST', '127.0.0.1');
    vi.stubEnv('PGPORT', String(port));
    return createPostgresContributionProvider();
  };

  afterEach(async () => {
    await database?.close();
    database = undefined;
  });

  it('reports an unreachable database as unavailable, so the caller keeps the draft', async () => {
    const closed = await startFakePostgres(() => []);
    await closed.close();
    const provider = providerFor(closed.port);

    await expect(provider.submit(request)).rejects.toMatchObject({
      name: 'ContributionProviderError',
      reason: 'unavailable',
    });
    await provider.close?.();
  });

  it('gives up on a database that stops answering, and can then be closed', async () => {
    const progress = new EventEmitter();
    const stuck = once(progress, 'stuck');
    database = await startFakePostgres((sql) => {
      if (!sql.startsWith('LOCK TABLE')) return [];
      progress.emit('stuck');
      return new Promise(() => undefined);
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const provider = providerFor(database.port);

    const submission = expect(provider.submit(request)).rejects.toMatchObject({
      reason: 'unavailable',
    });
    await stuck;
    // One wait for the statement and one for its rollback.
    await vi.advanceTimersByTimeAsync(BOUNDED_POOL_LIMITS.query_timeout);
    await vi.advanceTimersByTimeAsync(BOUNDED_POOL_LIMITS.query_timeout);
    await submission;
    // Closing waits for every connection in use, so none may still be waiting.
    await provider.close?.();
  });

  it('prepares the table before its transaction, holding no lock another submission needs', async () => {
    const statements: string[] = [];
    database = await startFakePostgres((sql) => {
      statements.push(sql.trim().split(/\s+/u).slice(0, 2).join(' '));
      return sql.includes('count(*)') ? [{ count: '0' }] : [];
    });
    const provider = providerFor(database.port);

    await expect(provider.submit(request)).resolves.toMatchObject({ status: 'accepted' });
    await provider.close?.();
    // LOCK TABLE is the first statement of the transaction that takes a lock.
    expect(
      statements.slice(statements.indexOf('BEGIN'), statements.indexOf('LOCK TABLE') + 1),
    ).toEqual(['BEGIN', 'LOCK TABLE']);
  });
});

/** Runs in CI, or wherever NAVOSS_TEST_DATABASE_URL points; see community-reports.db.test.ts. */
describe.skipIf(!available)('contribution provider on PostgreSQL', () => {
  it('stores submissions that arrive together instead of deadlocking', async () => {
    const schema = `contribution_test_${randomBytes(6).toString('hex')}`;
    const admin = new Pool({ connectionString: DATABASE_URL, max: 1 });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const url = new URL(DATABASE_URL);
    vi.stubEnv('PGHOST', url.hostname);
    vi.stubEnv('PGPORT', url.port === '' ? '5432' : url.port);
    vi.stubEnv('PGUSER', decodeURIComponent(url.username));
    vi.stubEnv('PGPASSWORD', decodeURIComponent(url.password));
    vi.stubEnv('PGDATABASE', url.pathname.slice(1));
    vi.stubEnv('PGOPTIONS', `-c search_path=${schema}`);
    const provider = createPostgresContributionProvider();
    try {
      await provider.submit(request);
      const together = await Promise.allSettled(
        Array.from({ length: 20 }, (_, index) =>
          provider.submit({ ...request, draftId: `together-${String(index)}` }),
        ),
      );
      expect(together.filter(({ status }) => status === 'rejected')).toEqual([]);
      const stored = await admin.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM ${schema}.contribution_submissions`,
      );
      expect(stored.rows[0]?.count).toBe('21');
    } finally {
      await provider.close?.();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  });
});
