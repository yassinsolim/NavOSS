import { EventEmitter, once } from 'node:events';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { BOUNDED_POOL_LIMITS } from '../src/bounded-pool.js';
import { createPostgresGooglePlaceQueryBudget } from '../src/google-place-query-budget.js';
import { startFakePostgres, type FakePostgres } from './support/fake-postgres.js';

describe('Google place query budget with a failing database', () => {
  let database: FakePostgres | undefined;

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await database?.close();
  });

  it('gives up on a database that stops answering, and can then be closed', async () => {
    const progress = new EventEmitter();
    const stuck = once(progress, 'stuck');
    database = await startFakePostgres((sql) => {
      if (!sql.includes('INSERT INTO')) return [];
      progress.emit('stuck');
      return new Promise(() => undefined);
    });
    vi.stubEnv('PGHOST', '127.0.0.1');
    vi.stubEnv('PGPORT', String(database.port));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const budget = createPostgresGooglePlaceQueryBudget();

    const reservation = expect(budget.reserve()).rejects.toThrow('timeout');
    await stuck;
    await vi.advanceTimersByTimeAsync(BOUNDED_POOL_LIMITS.query_timeout);
    await reservation;
    await budget.close?.();
  });
});
