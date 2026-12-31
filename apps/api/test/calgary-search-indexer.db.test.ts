import { randomBytes } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { dropAbandonedStagingTables } from '../src/calgary-search-indexer.js';

/**
 * Runs against a real PostgreSQL, in a schema of its own that it drops; see
 * `community-reports.db.test.ts` for a local database. Skips when none is reachable unless
 * NAVOSS_REQUIRE_TEST_DATABASE=1 (set in CI).
 */
const DATABASE_URL =
  process.env.NAVOSS_TEST_DATABASE_URL ?? 'postgres://navoss:navoss@127.0.0.1:5441/navoss';
const SCHEMA = `search_index_test_${randomBytes(6).toString('hex')}`;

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

describe.skipIf(!available)('abandoned Calgary search tables', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL, options: `-c search_path=${SCHEMA}` });
    await pool.query(`CREATE SCHEMA ${SCHEMA}`);
  });

  afterAll(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.end();
  });

  it('drops them and keeps the live, previous and in-progress tables', async () => {
    const now = Date.now();
    const old = `${(now - 24 * 3_600_000).toString(36)}_1a`;
    const kept = [
      'calgary_search_metadata',
      'calgary_search_places',
      `calgary_search_places_${(now - 60_000).toString(36)}_1b`,
      'calgary_search_places_previous',
    ];
    for (const name of [
      ...kept,
      `calgary_search_places_${old}`,
      `calgary_search_metadata_${old}`,
    ]) {
      await pool.query(`CREATE TABLE ${name} (id integer)`);
    }

    const client = await pool.connect();
    try {
      await dropAbandonedStagingTables(client, now);
      const timeout = await client.query<{ lock_timeout: string }>('SHOW lock_timeout');
      expect(timeout.rows[0]?.lock_timeout).toBe('0');
    } finally {
      client.release();
    }

    const left = await pool.query<{ tablename: string }>(
      'SELECT tablename FROM pg_tables WHERE schemaname = $1',
      [SCHEMA],
    );
    expect(left.rows.map(({ tablename }) => tablename).sort()).toEqual([...kept].sort());
  });
});
