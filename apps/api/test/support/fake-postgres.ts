import { createServer, type AddressInfo, type Socket } from 'node:net';

export interface FakePostgres {
  close(): Promise<void>;
  /** Drops every open connection, as a restarted server does. */
  dropConnections(): void;
  port: number;
}

type Row = Record<string, string>;

/** Rows for one statement. `connection` numbers the connections in the order they were opened. */
export type FakeAnswer = (sql: string, connection: number) => Promise<Row[]> | Row[];

const int16 = (value: number): Buffer => {
  const buffer = Buffer.alloc(2);
  buffer.writeInt16BE(value);
  return buffer;
};
const int32 = (value: number): Buffer => {
  const buffer = Buffer.alloc(4);
  buffer.writeInt32BE(value);
  return buffer;
};
const message = (type: string, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from(type), int32(body.length + 4), body]);
};
const text = (value: string): Buffer => Buffer.from(`${value}\0`);
const READY = message('Z', Buffer.from('I'));

function result(rows: Row[]): Buffer {
  const columns = Object.keys(rows[0] ?? {});
  const description = columns.flatMap((name) => [
    text(name),
    int32(0),
    int16(0),
    // Every column is sent as text.
    int32(25),
    int16(-1),
    int32(-1),
    int16(0),
  ]);
  return Buffer.concat([
    message('T', int16(columns.length), ...description),
    ...rows.map((row) =>
      message(
        'D',
        int16(columns.length),
        ...columns.flatMap((name) => {
          const value = Buffer.from(row[name] ?? '');
          return [int32(value.length), value];
        }),
      ),
    ),
    message('C', text(`SELECT ${String(rows.length)}`)),
  ]);
}

/**
 * Speaks just enough of the PostgreSQL protocol for the real `pg` client, so tests can control what
 * a database does to a connection (drop it, answer late, never answer) without having one.
 */
export async function startFakePostgres(answer: FakeAnswer): Promise<FakePostgres> {
  const sockets = new Set<Socket>();
  let opened = 0;
  const server = createServer((socket) => {
    const connection = ++opened;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    let pending = Buffer.alloc(0);
    let loggedIn = false;
    let prepared = '';
    let work = Promise.resolve();
    const run = (sql: string, after: Buffer): void => {
      work = work.then(async () => {
        const rows = await answer(sql, connection);
        if (!socket.destroyed) socket.write(Buffer.concat([result(rows), after]));
      });
    };
    socket.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      for (;;) {
        // The first message has no type byte.
        const header = loggedIn ? 1 : 0;
        if (pending.length < header + 4) return;
        const end = header + pending.readInt32BE(header);
        if (pending.length < end) return;
        const type = loggedIn ? String.fromCharCode(pending[0] ?? 0) : 'startup';
        const body = pending.subarray(header + 4, end);
        pending = pending.subarray(end);
        if (type === 'startup') {
          loggedIn = true;
          socket.write(Buffer.concat([message('R', int32(0)), READY]));
        } else if (type === 'Q') {
          run(body.subarray(0, -1).toString(), READY);
        } else if (type === 'P') {
          prepared = body.toString().split('\0')[1] ?? '';
          socket.write(message('1'));
        } else if (type === 'B') {
          socket.write(message('2'));
        } else if (type === 'E') {
          run(prepared, READY);
        } else if (type === 'X') {
          socket.end();
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const dropConnections = (): void => {
    for (const socket of sockets) socket.destroy();
  };
  return {
    close: () => {
      dropConnections();
      return new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
    dropConnections,
    port: (server.address() as AddressInfo).port,
  };
}
