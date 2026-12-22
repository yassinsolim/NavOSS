import { readFileSync } from 'node:fs';

import { ProvincialRoadEventResponseSchema } from '@navoss/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  createCalgaryConstructionRoadEventFeed,
  createCalgaryIncidentRoadEventFeed,
  normalizeCalgaryConstruction,
} from '../src/calgary-province-road-event-feed.js';
import { createDriveBcProvinceRoadEventFeed } from '../src/drivebc-province-road-event-feed.js';
import { createEdmontonRoadEventFeed } from '../src/edmonton-road-event-feed.js';
import {
  createRoadEventFeed,
  parseLocalDateTime,
  zonedTimeToInstant,
} from '../src/official-road-event-feed.js';
import {
  createProvincial511RoadEventFeed,
  normalize511Event,
} from '../src/provincial-511-road-event-feed.js';
import {
  createProvincialRoadEventService,
  ProvincialRoadEventsUnavailableError,
  roadEventKeysFromEnvironment,
} from '../src/provincial-road-events.js';
import {
  createTorontoRoadEventFeed,
  normalizeTorontoRestriction,
} from '../src/toronto-road-event-feed.js';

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
const edmonton = fixture('edmonton-traffic-disruptions-2026-11-15.json') as {
  metadata: { rowsUpdatedAt: number };
  rows: Record<string, unknown>[];
};
const toronto = fixture('toronto-road-restrictions-2026-11-15.json') as {
  payload: { Closure: Record<string, unknown>[] };
};
const calgary = fixture('calgary-open-data-2026-11-15.json') as {
  construction: { metadata: { rowsUpdatedAt: number }; rows: Record<string, unknown>[] };
  incident: { metadata: { rowsUpdatedAt: number }; rows: Record<string, unknown>[] };
};
const ontario511 = fixture('ontario-511-event-documentation-sample.json') as {
  rows: Record<string, unknown>[];
};
const alberta511 = fixture('alberta-511-event-documentation-sample.json') as {
  rows: Record<string, unknown>[];
};
const invalidKey = readFileSync(
  new URL('./fixtures/road-events/511-invalid-key-2026-11-15.xml', import.meta.url),
  'utf8',
);

function requestUrl(input: string | URL | Request): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
}

const CAPTURED = Date.parse('2026-11-15T09:30:00Z');

describe('local times', () => {
  it('converts wall time on both sides of daylight-saving transitions', () => {
    // Mountain: MST (UTC-7) before the 2026-03-08 spring-forward and MDT (UTC-6) in July. Alberta
    // has stayed at UTC-6 since then, so December 2026 is UTC-6 too.
    expect(
      new Date(parseLocalDateTime('2026-02-01T09:00:00', 'America/Edmonton') ?? 0).toISOString(),
    ).toBe('2026-02-01T16:00:00.000Z');
    expect(
      new Date(
        parseLocalDateTime('2026-07-01T09:00:00.000', 'America/Edmonton') ?? 0,
      ).toISOString(),
    ).toBe('2026-07-01T15:00:00.000Z');
    expect(
      new Date(parseLocalDateTime('2026-12-01T09:00:00', 'America/Edmonton') ?? 0).toISOString(),
    ).toBe('2026-12-01T15:00:00.000Z');
    // Toronto's repeated 01:30 on 2026-11-01 resolves to the first (daylight) occurrence.
    expect(
      new Date(
        zonedTimeToInstant(
          { day: 1, hour: 1, minute: 30, month: 11, year: 2026 },
          'America/Toronto',
        ),
      ).toISOString(),
    ).toBe('2026-11-01T05:30:00.000Z');
    // So does Edmonton's repeated 01:30 on 2025-11-02, its last fall-back.
    expect(
      new Date(
        zonedTimeToInstant(
          { day: 2, hour: 1, minute: 30, month: 11, year: 2025 },
          'America/Edmonton',
        ),
      ).toISOString(),
    ).toBe('2025-11-02T07:30:00.000Z');
    // Edmonton did not fall back on 2026-11-01: 02:30 that night is still UTC-6.
    expect(
      new Date(
        zonedTimeToInstant(
          { day: 1, hour: 2, minute: 30, month: 11, year: 2026 },
          'America/Edmonton',
        ),
      ).toISOString(),
    ).toBe('2026-11-01T08:30:00.000Z');
    // 02:30 on 2026-03-08 does not exist in Edmonton; it resolves past the gap.
    expect(
      new Date(
        zonedTimeToInstant(
          { day: 8, hour: 2, minute: 30, month: 3, year: 2026 },
          'America/Edmonton',
        ),
      ).toISOString(),
    ).toBe('2026-03-08T09:30:00.000Z');
    expect(parseLocalDateTime('2026-02-31', 'America/Edmonton')).toBeUndefined();
    expect(parseLocalDateTime('not a date', 'America/Edmonton')).toBeUndefined();
  });
});

describe('DriveBC province-wide events (recorded 2026-11-15)', () => {
  it('keeps every recorded event, maps closures and road conditions, and reads intervals as UTC', async () => {
    const urls: string[] = [];
    const feed = createDriveBcProvinceRoadEventFeed({
      clock: () => CAPTURED,
      fetchImplementation: (url) => {
        urls.push(requestUrl(url));
        return Promise.resolve(jsonResponse(driveBc.payload));
      },
    });
    const { events, source } = await feed.getSnapshot();

    expect(urls).toEqual([
      'https://api.open511.gov.bc.ca/events?format=json&status=ACTIVE&limit=500&offset=0',
    ]);
    expect(source).toMatchObject({
      incomplete: false,
      sourceId: 'drivebc-open511-events',
      status: 'current',
    });
    expect(events.length).toBeGreaterThan(0);
    const types = new Set(events.map((event) => event.type));
    expect(types.has('closure')).toBe(true);
    expect(types.has('road-condition')).toBe(true);
    const redgrave = driveBc.payload.events.find((event) => event.id === 'drivebc.ca/RIDE-100481');
    if (redgrave !== undefined) {
      // created 2026-07-14T14:44:12-07:00, interval "2026-07-14T21:44/".
      expect(events.find((event) => event.id === 'drivebc-open511:RIDE-100481')?.startsAt).toBe(
        '2026-07-14T21:44:00.000Z',
      );
    }
    for (const event of events) {
      expect(event.updatedAt).toBeDefined();
      expect(event.regionId).toBe('british-columbia');
      if (event.isFullClosure === true) expect(['closure', 'collision']).toContain(event.type);
    }
  });

  it('pages until a short page and drops isolated malformed rows as incomplete', async () => {
    const page = (offset: number) =>
      offset === 0
        ? Array.from({ length: 500 }, (_, index) => ({
            ...driveBc.payload.events[index % driveBc.payload.events.length],
            id: `drivebc.ca/PAGE-${String(index)}`,
          }))
        : [{ ...driveBc.payload.events[0], geography: { type: 'Polygon' } }];
    const feed = createDriveBcProvinceRoadEventFeed({
      clock: () => CAPTURED,
      fetchImplementation: (url) =>
        Promise.resolve(
          jsonResponse({
            events: page(Number(new URL(requestUrl(url)).searchParams.get('offset'))),
          }),
        ),
    });
    const { source } = await feed.getSnapshot();
    expect(source).toMatchObject({ incomplete: true, status: 'current' });
  });

  it('counts zeroed or swapped coordinates as malformed rows, never as an empty current feed', async () => {
    const corrupted = driveBc.payload.events.map((event) => ({
      ...event,
      geography: { coordinates: [0, 0], type: 'Point' },
    }));
    const feed = createDriveBcProvinceRoadEventFeed({
      clock: () => CAPTURED,
      fetchImplementation: () => Promise.resolve(jsonResponse({ events: corrupted })),
    });
    expect((await feed.getSnapshot()).source.status).toBe('unavailable');
  });

  it('fails the refresh when more than 10% of rows drift from the documented shape', async () => {
    const feed = createDriveBcProvinceRoadEventFeed({
      clock: () => CAPTURED,
      fetchImplementation: () =>
        Promise.resolve(
          jsonResponse({
            events: driveBc.payload.events.map((event) =>
              Object.fromEntries(Object.entries(event).filter(([key]) => key !== 'updated')),
            ),
          }),
        ),
    });
    expect((await feed.getSnapshot()).source.status).toBe('unavailable');
  });
});

describe('City of Edmonton traffic disruptions (recorded 2026-11-15)', () => {
  function edmontonFeed(now: number, metadata: unknown) {
    return createEdmontonRoadEventFeed({
      clock: () => now,
      fetchImplementation: (url) =>
        Promise.resolve(
          requestUrl(url).includes('/api/views/')
            ? metadata === undefined
              ? jsonResponse({}, 503)
              : jsonResponse(metadata)
            : jsonResponse(edmonton.rows),
        ),
    });
  }

  it('keeps calendar dates as dates and uses the dataset update time', async () => {
    const { events, source } = await edmontonFeed(CAPTURED, edmonton.metadata).getSnapshot();
    expect(source).toMatchObject({
      status: 'current',
      updatedAt: new Date(edmonton.metadata.rowsUpdatedAt * 1_000).toISOString(),
    });
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expect(event.startsAt).toBeUndefined();
      expect(event.startsOn).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
      expect(event.updatedAt).toBeUndefined();
    }
    expect(events.some((event) => event.type === 'special-event' || event.type === 'closure')).toBe(
      true,
    );
  });

  it('keeps an event through its last local day and drops it the next Edmonton day', async () => {
    const row = {
      ...edmonton.rows[0],
      finish_date: '2026-11-15T00:00:00.000',
      start_date: '2026-11-01T00:00:00.000',
    };
    const feedAt = (now: number) =>
      createEdmontonRoadEventFeed({
        clock: () => now,
        fetchImplementation: (url) =>
          Promise.resolve(
            requestUrl(url).includes('/api/views/')
              ? jsonResponse(edmonton.metadata)
              : jsonResponse([row]),
          ),
      });
    // Alberta has stayed at UTC-6 since 2026-11-01: 23:30 on 2026-11-15 is 05:30Z on the 16th,
    // still the last day locally, and 00:30 on the 16th is 06:30Z.
    expect((await feedAt(Date.parse('2026-11-16T05:30:00Z')).getSnapshot()).events).toHaveLength(1);
    expect((await feedAt(Date.parse('2026-11-16T06:30:00Z')).getSnapshot()).events).toHaveLength(0);
  });

  it('keeps one event per published point of a multi-point disruption', async () => {
    // Live feed 2026-11-15: disruption 1329 is published as two rows with different points.
    const row = { ...edmonton.rows[0], start_date: '2026-11-01T00:00:00.000' };
    const second = {
      ...row,
      point: { coordinates: [-113.4901, 53.5462], type: 'Point' },
    };
    const { events } = await createEdmontonRoadEventFeed({
      clock: () => CAPTURED,
      fetchImplementation: (url) =>
        Promise.resolve(
          requestUrl(url).includes('/api/views/')
            ? jsonResponse(edmonton.metadata)
            : jsonResponse([row, second]),
        ),
    }).getSnapshot();
    expect(events).toHaveLength(2);
    expect(new Set(events.map((event) => event.id)).size).toBe(2);
  });

  it('still serves rows when only the dataset metadata fails', async () => {
    const { source } = await edmontonFeed(CAPTURED, undefined).getSnapshot();
    expect(source.status).toBe('current');
    expect(source.updatedAt).toBeUndefined();
  });

  it('works out the local day once per snapshot, not once per event', async () => {
    // Every route reads the snapshots; once per event cost about 38 ms for Toronto's 1,100.
    const rows = Array.from({ length: 200 }, (_, index) => ({
      ...edmonton.rows[0],
      disruption_id: String(index),
      finish_date: '2026-11-15T00:00:00.000',
      start_date: '2026-11-01T00:00:00.000',
    }));
    const feed = createEdmontonRoadEventFeed({
      clock: () => CAPTURED,
      fetchImplementation: (url) =>
        Promise.resolve(
          jsonResponse(requestUrl(url).includes('/api/views/') ? edmonton.metadata : rows),
        ),
    });
    await feed.getSnapshot();
    const formatted = vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts');
    try {
      expect(feed.getCachedSnapshot().events).toHaveLength(200);
      expect(formatted).toHaveBeenCalledTimes(1);
    } finally {
      formatted.mockRestore();
    }
  });
});

describe('City of Toronto road restrictions (recorded 2026-11-15)', () => {
  it('keeps only rows the City says affect traffic now, with millisecond timestamps', async () => {
    const feed = createTorontoRoadEventFeed({
      clock: () => Date.parse('2026-11-15T10:00:00Z'),
      fetchImplementation: () => Promise.resolve(jsonResponse(toronto.payload)),
    });
    const { events, source } = await feed.getSnapshot();
    const affecting = toronto.payload.Closure.filter((row) => row.currImpact !== 'None');
    expect(events.length).toBeLessThanOrEqual(affecting.length);
    expect(events.length).toBeGreaterThan(0);
    expect(source.status).toBe('current');
    for (const event of events) {
      const row = toronto.payload.Closure.find(
        (candidate) => `toronto-restriction:${String(candidate.id)}` === event.id,
      );
      expect(row?.currImpact).not.toBe('None');
      expect(event.updatedAt).toBe(new Date(Number(row?.lastUpdated)).toISOString());
    }
    expect(
      events.filter((event) => event.type === 'closure').every((event) => event.isFullClosure),
    ).toBe(true);
  });
});

describe('City of Calgary datasets in the Alberta response (recorded 2026-11-15)', () => {
  it('keeps current incidents unverified with the City update time', async () => {
    const feed = createCalgaryIncidentRoadEventFeed({
      clock: () => CAPTURED,
      fetchImplementation: (url) =>
        Promise.resolve(
          jsonResponse(
            requestUrl(url).includes('/api/views/')
              ? calgary.incident.metadata
              : calgary.incident.rows,
          ),
        ),
    });
    const { events, source } = await feed.getSnapshot();
    expect(source).toMatchObject({ confidence: 'unverified', status: 'current' });
    expect(events[0]).toMatchObject({
      confidence: 'unverified',
      startsAt: '2026-11-15T07:24:34.000Z',
      type: 'incident',
      updatedAt: '2026-11-15T08:12:28.000Z',
    });
  });

  it('treats an explicit no-incidents row as an empty, complete feed', async () => {
    const feed = createCalgaryIncidentRoadEventFeed({
      clock: () => CAPTURED,
      fetchImplementation: (url) =>
        Promise.resolve(
          jsonResponse(
            requestUrl(url).includes('/api/views/')
              ? calgary.incident.metadata
              : [{ incident_info: 'NO TRAFFIC INCIDENTS' }],
          ),
        ),
    });
    expect((await feed.getSnapshot()).source).toMatchObject({
      eventCount: 0,
      incomplete: false,
      status: 'current',
    });
  });

  it('reads construction wall times in Calgary time: MST before 2026-03-08, UTC-6 from then on', () => {
    const row = calgary.construction.rows[0];
    // Across the 2026-03-08 spring-forward.
    const spring = normalizeCalgaryConstruction({
      ...row,
      end_dt: '2026-07-01T09:00:00.000',
      start_dt: '2026-02-01T09:00:00.000',
    });
    expect(spring.startsAt).toBe('2026-02-01T16:00:00.000Z');
    expect(spring.endsAt).toBe('2026-07-01T15:00:00.000Z');
    // No fall-back on 2026-11-01: December is still UTC-6.
    const summer = normalizeCalgaryConstruction({
      ...row,
      end_dt: '2026-12-31T15:00:00.000',
      start_dt: '2026-07-01T09:00:00.000',
    });
    expect(summer.startsAt).toBe('2026-07-01T15:00:00.000Z');
    expect(summer.endsAt).toBe('2026-12-31T21:00:00.000Z');
  });

  it('serves recorded construction rows as official', async () => {
    const feed = createCalgaryConstructionRoadEventFeed({
      clock: () => CAPTURED,
      fetchImplementation: (url) =>
        Promise.resolve(
          jsonResponse(
            requestUrl(url).includes('/api/views/')
              ? calgary.construction.metadata
              : calgary.construction.rows,
          ),
        ),
    });
    const { events, source } = await feed.getSnapshot();
    expect(source).toMatchObject({ confidence: 'official', status: 'current' });
    expect(
      events.every((event) => event.confidence === 'official' && event.type === 'construction'),
    ).toBe(true);
  });
});

describe('511 Alberta and Ontario 511', () => {
  it('is inert without a key: no request, not-configured', async () => {
    const fetchImplementation = vi.fn(() => Promise.resolve(jsonResponse([])));
    for (const province of ['alberta', 'ontario'] as const) {
      const feed = createProvincial511RoadEventFeed(province, '  ', { fetchImplementation });
      feed.start();
      expect((await feed.getSnapshot()).source).toMatchObject({
        eventCount: 0,
        status: 'not-configured',
      });
      feed.stop();
    }
    expect(fetchImplementation).not.toHaveBeenCalled();
    expect(
      roadEventKeysFromEnvironment({ ALBERTA_511_API_KEY: '', ONTARIO_511_API_KEY: ' k ' }),
    ).toEqual({
      ontario511ApiKey: 'k',
    });
  });

  it('normalizes the documented Ontario sample and sends the key as a query parameter', async () => {
    const urls: string[] = [];
    const feed = createProvincial511RoadEventFeed('ontario', 'test-key', {
      // Inside both documented events' planned windows.
      clock: () => Date.parse('2025-05-01T12:00:00Z'),
      fetchImplementation: (url) => {
        urls.push(requestUrl(url));
        return Promise.resolve(jsonResponse(ontario511.rows));
      },
    });
    const { events, source } = await feed.getSnapshot();
    expect(new URL(urls[0] ?? '').searchParams.get('key')).toBe('test-key');
    expect(source.status).toBe('current');
    expect(events[0]).toMatchObject({
      direction: 'Eastbound',
      roadwayName: 'HWY 401',
      sourceId: 'ontario-511-events',
      startsAt: new Date(1_744_084_740_000).toISOString(),
      type: 'construction',
      updatedAt: new Date(1_742_491_980_000).toISOString(),
    });
    expect(events[0]?.severity).toBeUndefined();
  });

  it('maps the documented Alberta sample types and severity', () => {
    expect(
      alberta511.rows.map((row) => {
        const event = normalize511Event(row, 'alberta');
        return [event?.type, event?.severity, event?.direction];
      }),
    ).toEqual([
      ['special-event', undefined, 'West'],
      ['incident', 'major', 'South'],
    ]);
  });

  it('counts an event placed outside the province as a malformed row', async () => {
    const swapped = { ...ontario511.rows[0], Latitude: -79.668724, Longitude: 43.63599 };
    const feed = createProvincial511RoadEventFeed('ontario', 'test-key', {
      clock: () => Date.parse('2025-05-01T12:00:00Z'),
      fetchImplementation: () => Promise.resolve(jsonResponse([...ontario511.rows, swapped])),
    });
    expect((await feed.getSnapshot()).source).toMatchObject({
      incomplete: true,
      status: 'current',
    });
  });

  it('reports the recorded Invalid Key answer as unavailable', async () => {
    const feed = createProvincial511RoadEventFeed('ontario', 'revoked', {
      fetchImplementation: () =>
        Promise.resolve(
          new Response(invalidKey, { headers: { 'content-type': 'application/xml' }, status: 400 }),
        ),
    });
    expect((await feed.getSnapshot()).source.status).toBe('unavailable');
  });
});

describe('feed freshness', () => {
  it('serves the last valid snapshot as stale within its bound, then unavailable', async () => {
    let now = CAPTURED;
    let offline = false;
    const feed = createTorontoRoadEventFeed({
      clock: () => now,
      fetchImplementation: () =>
        Promise.resolve(offline ? jsonResponse({}, 503) : jsonResponse(toronto.payload)),
    });
    const first = await feed.getSnapshot();
    expect(first.source.status).toBe('current');
    offline = true;
    now += 301_000;
    const stale = await feed.getSnapshot();
    expect(stale.source).toMatchObject({ checkedAt: first.source.checkedAt, status: 'stale' });
    expect(stale.events).toEqual(first.events);
    now += 3_600_000;
    expect(await feed.getSnapshot()).toMatchObject({
      events: [],
      source: { status: 'unavailable' },
    });
  });

  it('shares one request between concurrent callers', async () => {
    const fetchImplementation = vi.fn(() => Promise.resolve(jsonResponse(toronto.payload)));
    const feed = createTorontoRoadEventFeed({ clock: () => CAPTURED, fetchImplementation });
    await Promise.all([feed.getSnapshot(), feed.getSnapshot(), feed.getSnapshot()]);
    expect(fetchImplementation).toHaveBeenCalledOnce();
  });

  it('reports a failure by name only, never the URL', async () => {
    const failures: unknown[] = [];
    const feed = createProvincial511RoadEventFeed('alberta', 'secret-key', {
      fetchImplementation: () => Promise.reject(new TypeError('fetch failed')),
      onFailure: (failure) => failures.push(failure),
    });
    await feed.getSnapshot();
    expect(JSON.stringify(failures)).not.toContain('secret-key');
    expect(failures).toEqual([{ errorName: 'TypeError', sourceId: 'alberta-511-events' }]);
  });
});

describe('provincial road-event service', () => {
  const descriptor = {
    attribution: 'Test',
    confidence: 'official',
    documentationUrl: 'https://example.ca/doc',
    licenseUrl: 'https://example.ca/licence',
    maximumAgeSeconds: 3_600,
    name: 'Test',
    refreshIntervalSeconds: 300,
    timeZone: 'America/Toronto',
  } as const;

  it('merges sources newest first and summarises their states', async () => {
    const toronto511 = createTorontoRoadEventFeed({
      clock: () => Date.parse('2026-11-15T10:00:00Z'),
      fetchImplementation: () => Promise.resolve(jsonResponse(toronto.payload)),
    });
    const service = createProvincialRoadEventService(
      {
        alberta: [],
        'british-columbia': [],
        ontario: [createProvincial511RoadEventFeed('ontario', undefined), toronto511],
      },
      () => Date.parse('2026-11-15T10:00:00Z'),
    );
    const response = await service.getRoadEvents('ontario');
    expect(ProvincialRoadEventResponseSchema.parse(response)).toEqual(response);
    expect(response).toMatchObject({ degraded: true, regionId: 'ontario', stale: false });
    expect(response.sources.map((source) => [source.sourceId, source.status])).toEqual([
      ['ontario-511-events', 'not-configured'],
      ['toronto-road-restrictions', 'current'],
    ]);
    const times = response.events.map((event) => Date.parse(event.updatedAt ?? ''));
    expect([...times].sort((left, right) => right - left)).toEqual(times);
  });

  it('orders a future source timestamp as the fetch time, never above it', async () => {
    const now = Date.parse('2026-11-15T10:00:00Z');
    const base = normalizeTorontoRestriction(
      toronto.payload.Closure.find((row) => row.currImpact === 'High'),
    );
    if (base === undefined) throw new Error('fixture has an affecting row');
    const feed = createRoadEventFeed(
      { ...descriptor, sourceId: 'toronto-road-restrictions' },
      () =>
        Promise.resolve({
          droppedRows: 0,
          events: [
            { ...base, id: 'z-clock-skew', updatedAt: '2026-11-16T10:00:00.000Z' },
            { ...base, id: 'a-updated-at-fetch', updatedAt: '2026-11-15T10:00:00.000Z' },
          ],
          totalRows: 2,
        }),
      { clock: () => now },
    );
    const service = createProvincialRoadEventService(
      { alberta: [], 'british-columbia': [], ontario: [feed] },
      () => now,
    );
    expect((await service.getRoadEvents('ontario')).events.map((event) => event.id)).toEqual([
      'a-updated-at-fetch',
      'z-clock-skew',
    ]);
  });

  it("caps a future timestamp at its own source's check time, not the response time", async () => {
    let now = Date.parse('2026-11-15T10:00:00Z');
    let torontoUp = true;
    const base = normalizeTorontoRestriction(
      toronto.payload.Closure.find((row) => row.currImpact === 'High'),
    );
    if (base === undefined) throw new Error('fixture has an affecting row');
    const torontoFeed = createRoadEventFeed(
      { ...descriptor, sourceId: 'toronto-road-restrictions' },
      () =>
        torontoUp
          ? Promise.resolve({
              droppedRows: 0,
              events: [{ ...base, id: 'toronto-skewed', updatedAt: '2026-11-16T10:00:00.000Z' }],
              totalRows: 1,
            })
          : Promise.reject(new Error('offline')),
      { clock: () => now },
    );
    const ontario511Event = normalize511Event(ontario511.rows[0], 'ontario');
    if (ontario511Event === undefined) throw new Error('documented sample');
    const feed511 = createRoadEventFeed(
      { ...descriptor, sourceId: 'ontario-511-events' },
      () =>
        Promise.resolve({
          droppedRows: 0,
          events: [
            {
              ...ontario511Event,
              endsAt: undefined,
              id: 'ontario-511-real',
              startsAt: '2026-11-15T09:00:00.000Z',
              updatedAt: '2026-11-15T10:04:00.000Z',
            },
          ],
          totalRows: 1,
        }),
      { clock: () => now },
    );
    const service = createProvincialRoadEventService(
      { alberta: [], 'british-columbia': [], ontario: [torontoFeed, feed511] },
      () => now,
    );
    await torontoFeed.getSnapshot();
    torontoUp = false;
    now = Date.parse('2026-11-15T10:05:00Z');
    expect((await service.getRoadEvents('ontario')).events.map((event) => event.id)).toEqual([
      'ontario-511-real',
      'toronto-skewed',
    ]);
  });

  it('fails closed when no source of the region has data', async () => {
    const dead = createRoadEventFeed({ ...descriptor, sourceId: 'toronto-road-restrictions' }, () =>
      Promise.reject(new Error('dead')),
    );
    const service = createProvincialRoadEventService({
      alberta: [],
      'british-columbia': [],
      ontario: [createProvincial511RoadEventFeed('ontario', undefined), dead],
    });
    await expect(service.getRoadEvents('ontario')).rejects.toBeInstanceOf(
      ProvincialRoadEventsUnavailableError,
    );
  });
});
