import { describe, expect, it } from 'vitest';

import { fixtureValue } from '../../../packages/contracts/test/fixture-value.js';
import { createDriveBcProvinceRoadEventFeed } from '../src/drivebc-province-road-event-feed.js';
import { createProvincial511RoadEventFeed } from '../src/provincial-511-road-event-feed.js';
import { selectClosureEvents } from '../src/route-closures/events.js';
import alberta from './fixtures/road-events/alberta-511-event-documentation-sample.json' with { type: 'json' };
import official from './fixtures/road-events/official-closures-2026-11-27.json' with { type: 'json' };

describe('511 closures whose schedule spans a clock change', () => {
  // The documented Alberta row, made a full closure on Fridays noon to 1 p.m. in autumn 2023:
  // the source lists the weeks before and after 5 November separately, each in its own offset.
  const row = {
    ...fixtureValue(alberta.rows[0]),
    IsFullClosure: true,
    PlannedEndDate: Date.parse('2023-12-01T07:00:00Z') / 1_000,
    RecurrenceSchedules: [
      {
        DaysOfWeek: ['Friday'],
        EndDate: '11/4/2023 11:59:00 PM-06:00:00',
        StartDate: '10/19/2023 12:07:00 PM-06:00:00',
        Times: [{ EndTime: '13:00:00-06:00:00', StartTime: '12:00:00-06:00:00' }],
      },
      {
        DaysOfWeek: ['Friday'],
        EndDate: '11/30/2023 11:59:00 PM-07:00:00',
        StartDate: '11/6/2023 12:00:00 AM-07:00:00',
        Times: [{ EndTime: '13:00:00-07:00:00', StartTime: '12:00:00-07:00:00' }],
      },
    ],
  };

  async function select(clock: string, input: unknown = row) {
    const now = Date.parse(clock);
    const feed = createProvincial511RoadEventFeed('alberta', 'fixture-only-key', {
      clock: () => now,
      fetchImplementation: () => Promise.resolve(Response.json([input])),
    });
    return selectClosureEvents([await feed.getSnapshot()], now);
  }

  it('is in force on either side of the change', async () => {
    expect((await select('2023-10-20T18:20:00Z')).events).toHaveLength(1);
    expect((await select('2023-11-10T19:20:00Z')).events).toHaveLength(1);
    // 11:20 a.m. in November: open, although it would be 12:20 p.m. in October's offset.
    expect((await select('2023-11-10T18:20:00Z')).rejected['outside-window']).toBe(1);
  });

  it('still refuses a row in force whose hours carry the wrong offset', async () => {
    const [october] = row.RecurrenceSchedules;
    const wrong = {
      ...row,
      RecurrenceSchedules: [
        {
          ...october,
          Times: [{ EndTime: '13:00:00-07:00:00', StartTime: '12:00:00-07:00:00' }],
        },
      ],
    };
    expect((await select('2023-10-20T18:20:00Z', wrong)).rejected['schedule-uncertain']).toBe(1);
  });
});

describe('closure selection on an unchanged DriveBC snapshot', () => {
  it('validates each source row once, however many routes are planned', async () => {
    const now = Date.parse(official.retrievedAt);
    const feed = createDriveBcProvinceRoadEventFeed({
      clock: () => now,
      fetchImplementation: () => Promise.resolve(Response.json({ events: official.driveBc.rows })),
    });
    const snapshot = await feed.getSnapshot();
    let reads = 0;
    for (const { row } of fixtureValue(snapshot.routingRows)) {
      if (typeof row !== 'object' || row === null || !('geography' in row)) continue;
      const { geography } = row;
      Object.defineProperty(row, 'geography', {
        enumerable: true,
        get: () => {
          reads += 1;
          return geography;
        },
      });
    }

    const first = selectClosureEvents([snapshot], now);
    expect(first.events).toHaveLength(7);
    const readsAfterFirst = reads;
    expect(readsAfterFirst).toBeGreaterThan(0);

    expect(selectClosureEvents([snapshot], now)).toEqual(first);
    expect(reads).toBe(readsAfterFirst);
  });
});
