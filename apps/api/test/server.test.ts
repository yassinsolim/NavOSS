import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { startFakePostgres, type FakePostgres } from './support/fake-postgres.js';

const PRELOAD = new URL('./support/server-process-preload.mjs', import.meta.url).href;

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, 'close');
  return port;
}

describe('server process', () => {
  let database: FakePostgres | undefined;
  let server: ChildProcess | undefined;

  afterEach(async () => {
    server?.kill('SIGKILL');
    await database?.close();
  });

  it('answers the request in progress on SIGTERM, then exits by itself', async () => {
    const progress = new EventEmitter();
    const storing = once(progress, 'storing');
    const stored = once(progress, 'store');
    database = await startFakePostgres(async (sql) => {
      if (sql.includes('INSERT INTO contribution_submissions')) {
        progress.emit('storing');
        await stored;
      }
      return sql.includes('count(*)') ? [{ count: '0' }] : [];
    });
    const port = String(await freePort());
    const origin = `http://127.0.0.1:${port}`;
    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        '--import',
        PRELOAD,
        fileURLToPath(new URL('../src/server.ts', import.meta.url)),
      ],
      {
        env: {
          ...process.env,
          HOST: '127.0.0.1',
          PGHOST: '127.0.0.1',
          PGPORT: String(database.port),
          PORT: port,
        },
        stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
      },
    );
    server = child;
    const exited = once(child, 'exit');
    let output = '';
    const listening = once(progress, 'listening');
    child.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes('Server listening')) progress.emit('listening');
    });
    await Promise.race([listening, exited]);

    const response = fetch(`${origin}/v1/contributions`, {
      body: JSON.stringify({
        createdAt: '2026-07-30T23:00:00.000Z',
        description: 'The place entrance is on the wrong side.',
        draftId: 'draft-1',
        type: 'place-correction',
      }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    });
    await storing;
    if (process.platform === 'win32') child.send('SIGTERM');
    else child.kill('SIGTERM');
    // New connections are refused once the server is closing, and only then may the write finish.
    await expect
      .poll(
        () =>
          fetch(`${origin}/health`).then(
            () => 'open',
            () => 'closed',
          ),
        { timeout: 10_000 },
      )
      .toBe('closed');
    progress.emit('store');

    expect((await response).status).toBe(202);
    expect(await exited).toEqual([0, null]);
  }, 40_000);
});
