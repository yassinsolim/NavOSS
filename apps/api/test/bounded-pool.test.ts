import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBoundedPool } from '../src/bounded-pool.js';
import { startFakePostgres, type FakePostgres } from './support/fake-postgres.js';

describe('bounded pool', () => {
  let database: FakePostgres | undefined;

  afterEach(async () => {
    vi.unstubAllEnvs();
    await database?.close();
  });

  it('survives the server dropping a connection that is inside a transaction', async () => {
    database = await startFakePostgres(() => []);
    vi.stubEnv('PGHOST', '127.0.0.1');
    vi.stubEnv('PGPORT', String(database.port));
    const pool = createBoundedPool(1);
    const client = await pool.connect();
    await client.query('BEGIN');

    // `end` follows the client's `error` event. An unheard `error` throws in the socket callback,
    // which ends a real process and here means that `end` never comes.
    const ended = new Promise<void>((resolve) => {
      client.on('end', resolve);
    });
    database.dropConnections();
    await ended;

    // The failure reaches the caller through its next statement, and the connection is replaced.
    await expect(client.query('COMMIT')).rejects.toThrow();
    client.release();
    await expect(pool.query('SELECT 1')).resolves.toMatchObject({ rows: [] });
    await pool.end();
  });
});
