import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createCalgaryConstructionRoadEventFeed } from '../src/calgary-province-road-event-feed.js';
import { createDriveBcProvinceRoadEventFeed } from '../src/drivebc-province-road-event-feed.js';

function fixture(name: string): unknown {
  return JSON.parse(
    readFileSync(new URL(`./fixtures/road-events/${name}`, import.meta.url), 'utf8'),
  ) as unknown;
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    headers: { 'content-type': 'application/json' },
    status,
  });
}

const driveBc = fixture('drivebc-open511-2026-11-15.json') as {
  payload: { events: Record<string, unknown>[] };
};
const calgary = fixture('calgary-open-data-2026-11-15.json') as {
  construction: { metadata: { rowsUpdatedAt: number }; rows: Record<string, unknown>[] };
};
const NOW = Date.parse('2026-11-25T12:00:00Z');

async function driveBcEvents(schedule: unknown, now = NOW) {
  const feed = createDriveBcProvinceRoadEventFeed({
    clock: () => now,
    fetchImplementation: () =>
      Promise.resolve(jsonResponse({ events: [{ ...driveBc.payload.events[0], schedule }] })),
  });
  return (await feed.getSnapshot()).events;
}

describe('DriveBC events with several schedule periods', () => {
  const past = '2026-11-01T02:00/2026-11-01T12:00';
  const present = '2026-11-25T02:00/2026-11-25T20:00';
  const future = '2026-12-02T02:00/2026-12-02T12:00';

  it.each([
    ['in time order', [past, present, future]],
    ['in reverse order', [future, present, past]],
  ])('lists an event whose current interval is not the first, %s', async (_order, intervals) => {
    await expect(driveBcEvents({ intervals })).resolves.toMatchObject([
      { endsAt: '2026-11-25T20:00:00.000Z', startsAt: '2026-11-25T02:00:00.000Z' },
    ]);
  });

  it('lists an event whose current recurring schedule is not the first', async () => {
    const events = await driveBcEvents({
      recurring_schedules: [
        { end_date: '2026-11-10', start_date: '2026-11-01' },
        { end_date: '2026-11-25', start_date: '2026-11-20' },
      ],
    });
    expect(events).toMatchObject([{ endsOn: '2026-11-25', startsOn: '2026-11-20' }]);
  });

  it('still hides an event between two periods or after the last one', async () => {
    await expect(driveBcEvents({ intervals: [past, future] })).resolves.toEqual([]);
    await expect(driveBcEvents({ intervals: [past] })).resolves.toEqual([]);
  });
});

describe('City of Calgary rows without dataset metadata', () => {
  it.each([
    ['fails', () => jsonResponse({}, 503)],
    ['has no timestamp', () => jsonResponse({ name: 'Construction Detours' })],
  ])('keeps serving the rows when the metadata request %s', async (_case, metadata) => {
    const captured = calgary.construction.metadata.rowsUpdatedAt * 1_000;
    const feed = createCalgaryConstructionRoadEventFeed({
      clock: () => captured,
      fetchImplementation: (input) =>
        Promise.resolve(
          input === 'https://city.test/metadata'
            ? metadata()
            : jsonResponse(calgary.construction.rows),
        ),
      dataUrl: 'https://city.test/rows',
      metadataUrl: 'https://city.test/metadata',
    });
    const { events, source } = await feed.getSnapshot();
    expect(source.status).toBe('current');
    expect(source.updatedAt).toBeUndefined();
    expect(events.length).toBeGreaterThan(0);
  });
});
