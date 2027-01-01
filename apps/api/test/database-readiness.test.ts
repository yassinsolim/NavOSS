// Unit coverage for database-readiness.ts, which no other test file covers. Pool is mocked so no
// PostgreSQL is needed: the readiness must report down when the pool errors or the query fails,
// up when it answers, and must not exist at all without PGHOST.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createConfiguredDatabaseReadiness } from '../src/database-readiness.js';

interface FakePool {
  end: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  query: ReturnType<typeof vi.fn>;
}

const poolInstances: FakePool[] = [];
const poolConfigs: unknown[] = [];

function lastPool(): FakePool {
  const pool = poolInstances.at(-1);
  if (pool === undefined) throw new Error('no pool was created');
  return pool;
}

vi.mock('pg', () => {
  class Pool {
    query = vi.fn();
    on = vi.fn();
    end = vi.fn();
    constructor(config: unknown) {
      poolConfigs.push(config);
      poolInstances.push(this);
    }
  }
  return { Pool };
});

describe('configured database readiness', () => {
  afterEach(() => {
    poolInstances.length = 0;
    poolConfigs.length = 0;
    vi.clearAllMocks();
  });

  it('no PGHOST means no readiness object at all', () => {
    expect(createConfiguredDatabaseReadiness({ PGHOST: undefined })).toBeUndefined();
    expect(createConfiguredDatabaseReadiness({ PGHOST: '' })).toBeUndefined();
  });

  it('a database that answers is ready', async () => {
    const readiness = createConfiguredDatabaseReadiness({ PGHOST: 'db.internal' });
    const pool = lastPool();
    pool.query.mockResolvedValue({ rows: [] });
    expect(await readiness?.isReady()).toBe(true);
    expect(pool.query.mock.calls.at(-1)?.[0]).toBe('SELECT 1');
    // one connection, short timeouts: a hung database must not hang the probe
    expect(poolConfigs.at(-1)).toMatchObject({
      connectionTimeoutMillis: 2_000,
      max: 1,
      query_timeout: 3_000,
      statement_timeout: 2_000,
    });
    await readiness?.close();
    expect(pool.end).toHaveBeenCalledTimes(1);
  });

  it('a database that errors on the query is not ready', async () => {
    const readiness = createConfiguredDatabaseReadiness({ PGHOST: 'db.internal' });
    const pool = lastPool();
    pool.query.mockRejectedValue(new Error('connection refused'));
    expect(await readiness?.isReady()).toBe(false);
    await readiness?.close();
  });
});
