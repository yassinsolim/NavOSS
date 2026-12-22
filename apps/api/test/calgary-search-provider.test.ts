import { once } from 'node:events';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { setTimeout as realDelay } from 'node:timers/promises';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createPostgresCalgarySearchProvider } from '../src/calgary-search-provider.js';

const metadataRows = [
  {
    dataset_id: 'vdjc-pybd',
    dataset_updated_at: new Date('2026-07-20T00:00:00Z'),
    indexed_at: new Date('2026-07-20T12:00:00Z'),
    row_count: 18_861,
    source: 'business',
  },
  {
    dataset_id: 's8b3-j88p',
    dataset_updated_at: new Date('2026-07-20T00:00:00Z'),
    indexed_at: new Date('2026-07-20T12:00:00Z'),
    row_count: 418_471,
    source: 'address',
  },
];

type DatabaseQuery = (queryText: string, values?: unknown[]) => Promise<{ rows: unknown[] }>;

describe('Calgary indexed search provider', () => {
  it('rejects metadata failures before starting a place query', async () => {
    const query = vi.fn<DatabaseQuery>().mockRejectedValueOnce(new Error('metadata unavailable'));
    const provider = createPostgresCalgarySearchProvider({ database: { query } });

    await expect(provider.search({ limit: 8, q: 'Calgary Tower' })).rejects.toThrow(
      'metadata unavailable',
    );
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('returns authoritative business autocomplete results', async () => {
    const query = vi
      .fn<DatabaseQuery>()
      .mockResolvedValueOnce({ rows: metadataRows })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({
        rows: [
          {
            category: 'poi',
            confidence: 0.99,
            id: 'calgary-business:40592',
            label: 'Cosmos Collision, 9298 Horton Rd SW, Haysboro, Calgary, AB',
            latitude: 50.9722075,
            longitude: -114.074147,
            name: 'Cosmos Collision',
          },
        ],
      });
    const provider = createPostgresCalgarySearchProvider({
      clock: () => Date.parse('2026-07-20T13:00:00Z'),
      database: { query },
    });

    const response = await provider.search({ limit: 8, q: 'Cosmos Collisions' });

    expect(query.mock.calls[1]?.[1]).toEqual([
      'cosmos collisions',
      'cosmos:* & collisions:*',
      8,
      null,
      null,
      false,
    ]);
    expect(query.mock.calls[2]?.[1]).toEqual(['cosmos collisions', 8, null, null, 0.58, false]);
    expect(response.results[0]).toMatchObject({
      center: { latitude: 50.9722075, longitude: -114.074147 },
      name: 'Cosmos Collision',
    });
    expect(response.source.id).toBe('calgary-open-data-index');
  });

  it('requests distance-first indexed results for category searches', async () => {
    const query = vi
      .fn<DatabaseQuery>()
      .mockResolvedValueOnce({ rows: metadataRows })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });
    const provider = createPostgresCalgarySearchProvider({ database: { query } });

    await provider.search({
      latitude: 51.0447,
      limit: 20,
      longitude: -114.0719,
      q: 'restaurant',
      sort: 'distance',
    });

    expect(query.mock.calls[1]?.[1]).toEqual([
      'restaurant',
      'restaurant:*',
      20,
      51.0447,
      -114.0719,
      true,
    ]);
    expect(query.mock.calls[1]?.[0]).toContain('WHEN $6::boolean');
    expect(query.mock.calls[2]?.[1]).toEqual(['restaurant', 20, 51.0447, -114.0719, 0.58, true]);
    expect(query.mock.calls[2]?.[0]).toContain('WHEN $6::boolean');
  });

  it('normalizes an exact long-form public address before querying', async () => {
    const query = vi
      .fn<DatabaseQuery>()
      .mockResolvedValueOnce({ rows: metadataRows })
      .mockResolvedValueOnce({
        rows: [
          {
            category: 'address',
            confidence: 1,
            id: 'calgary-address:800-macleod-tr-se',
            label: '800 Macleod Trail SE, Calgary, AB',
            latitude: 51.04539715854496,
            longitude: -114.05792721246195,
            name: '800 Macleod Trail SE',
          },
        ],
      });
    const provider = createPostgresCalgarySearchProvider({
      clock: () => Date.parse('2026-07-20T13:00:00Z'),
      database: { query },
    });

    const response = await provider.search({ limit: 8, q: '800 Macleod Trail Southeast' });

    expect(query.mock.calls[1]?.[1]?.[0]).toBe('800 macleod tr se');
    expect(response.results[0]).toMatchObject({
      category: 'address',
      confidence: 1,
      name: '800 Macleod Trail SE',
    });
  });
});

const READY_FOR_QUERY = [0x5a, 0, 0, 0, 5, 0x49];
const closers: (() => Promise<void>)[] = [];

/**
 * A PostgreSQL server reduced to what the real `pg` client needs: it accepts the startup and,
 * unless it is silent, answers every simple query with no rows.
 */
async function startFakePostgres(silent: boolean) {
  const sockets = new Set<Socket>();
  const firstQuery = Promise.withResolvers<undefined>();
  let connections = 0;
  const server = createServer((socket) => {
    connections += 1;
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.on('close', () => sockets.delete(socket));
    let started = false;
    socket.on('data', (data) => {
      if (!started) {
        started = true;
        // AuthenticationOk.
        socket.write(Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0, ...READY_FOR_QUERY]));
        return;
      }
      if (data[0] !== 0x51) return;
      firstQuery.resolve(undefined);
      if (silent) return;
      // CommandComplete.
      socket.write(
        Buffer.concat([
          Buffer.from([0x43, 0, 0, 0, 13]),
          Buffer.from('SELECT 0\0'),
          Buffer.from(READY_FOR_QUERY),
        ]),
      );
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const dropConnections = async () => {
    const closed = [...sockets].map((socket) => once(socket, 'close'));
    for (const socket of sockets) socket.destroy();
    await Promise.all(closed);
  };
  closers.push(async () => {
    await dropConnections();
    server.close();
    await once(server, 'close');
  });
  const { port } = server.address() as AddressInfo;
  return {
    connectionString: `postgres://search@127.0.0.1:${String(port)}/search`,
    connections: () => connections,
    dropConnections,
    firstQuery: firstQuery.promise,
  };
}

describe('Calgary indexed search provider on its own connection pool', () => {
  afterEach(async () => {
    vi.useRealTimers();
    await Promise.all(closers.splice(0).map((close) => close()));
  });

  it('survives the database closing an idle connection and reconnects for the next query', async () => {
    const postgres = await startFakePostgres(false);
    const provider = createPostgresCalgarySearchProvider({
      connectionString: postgres.connectionString,
    });
    // An error nobody listens for is an uncaught exception, which ends the API process.
    const runnerListeners = process.listeners('uncaughtException');
    const uncaught: unknown[] = [];
    process.removeAllListeners('uncaughtException');
    process.on('uncaughtException', (error) => uncaught.push(error));
    try {
      // The fake database has no index tables, so the provider is reachable but not ready.
      await expect(provider.isReady?.()).resolves.toBe(false);
      expect(postgres.connections()).toBe(1);

      await postgres.dropConnections();
      // The pool has to notice the closed socket while its connection is idle, and it signals
      // nothing when it discards one: a real pause is the only way to let that happen.
      await realDelay(200);

      await expect(provider.isReady?.()).resolves.toBe(false);
      expect(postgres.connections()).toBe(2);
      expect(uncaught).toEqual([]);
    } finally {
      process.removeAllListeners('uncaughtException');
      for (const listener of runnerListeners) process.on('uncaughtException', listener);
    }
  });

  it('stops waiting for a database that accepts a query and never answers it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const postgres = await startFakePostgres(true);
    const provider = createPostgresCalgarySearchProvider({
      connectionString: postgres.connectionString,
    });

    const ready = provider.isReady?.();
    await postgres.firstQuery;
    vi.advanceTimersByTime(3_000);

    await expect(ready).resolves.toBe(false);
    expect(postgres.connections()).toBe(1);
  }, 3_000);
});
