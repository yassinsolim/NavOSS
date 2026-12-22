import { describe, expect, it } from 'vitest';

import { createDriveBcRoadEventProvider } from '../src/drivebc-road-event-provider.js';

const event = {
  '+ivr_message': 'Highway 97 utility work.',
  '+linear_reference_km': 126.09,
  areas: [],
  created: '2026-07-21T09:33:36-07:00',
  description: 'Highway 97, in both directions. Bridge maintenance near Kelowna.',
  event_subtypes: ['ROAD_MAINTENANCE'],
  event_type: 'CONSTRUCTION',
  geography: { coordinates: [-119.421082, 49.889277], type: 'Point' },
  headline: 'CONSTRUCTION',
  id: 'drivebc.ca/DBC-1',
  jurisdiction_url: 'https://api.open511.gov.bc.ca/jurisdiction',
  roads: [{ direction: 'BOTH', name: 'Highway 97' }],
  severity: 'MINOR',
  status: 'ACTIVE',
  updated: '2026-07-26T21:00:00-07:00',
  url: 'https://api.open511.gov.bc.ca/events/drivebc.ca/DBC-1',
};

const closure = {
  ...event,
  description: 'Highway 97 is closed in both directions after a vehicle incident.',
  event_type: 'INCIDENT',
  id: 'drivebc.ca/DBC-2',
};

describe('DriveBC schedules that end before they start', () => {
  it.each([
    [
      'one overnight work window',
      {
        recurring_schedules: [
          {
            daily_end_time: '05:00',
            daily_start_time: '21:00',
            days: [5],
            end_date: '2026-07-31',
            start_date: '2026-07-31',
          },
        ],
      },
      '2026-08-01T04:00:00.000Z',
    ],
    [
      'an inverted interval',
      { intervals: ['2026-07-31T12:00/2026-07-31T04:00'] },
      '2026-07-31T12:00:00.000Z',
    ],
    [
      'an end before the report, without a start',
      { intervals: ['/2026-07-01T04:00'] },
      '2026-07-21T16:33:36.000Z',
    ],
  ])('keeps the feed and drops only the end of %s', async (_name, schedule, startsAt) => {
    const provider = createDriveBcRoadEventProvider({
      fetchImplementation: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              events: [{ ...event, schedule }, closure],
              meta: { up_url: '', url: '/events', version: 'v1' },
              pagination: { offset: '0' },
            }),
          ),
        ),
    });

    const response = await provider.getRoadEvents();

    expect(response.events.map(({ id }) => id)).toEqual([
      'drivebc-open511:DBC-1',
      'drivebc-open511:DBC-2',
    ]);
    expect(response.events[0]?.startsAt).toBe(startsAt);
    expect(response.events[0]).not.toHaveProperty('endsAt');
    expect(response.events[1]?.isFullClosure).toBe(true);
  });
});
