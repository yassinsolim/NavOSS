import { describe, expect, it } from 'vitest';

import {
  createDriveBcTrafficCameraProvider,
  DriveBcTrafficCameraProviderError,
} from '../src/drivebc-traffic-camera-provider.js';
import { writtenInstruction } from '../src/road-names.js';
import { type PlacedBarrier, routeCrossesBarrier } from '../src/route-closures/graph.js';

describe('a route number on a numbered street', () => {
  const written = (route: string, name: string) =>
    writtenInstruction(`Turn right onto ${route}/${name}.`, [
      [
        { isRouteNumber: true, value: route },
        { isRouteNumber: false, value: name },
      ],
    ]);

  it('keeps the highway number when the street only shares it', () => {
    // OpenStreetMap: Saskatchewan Highway 2 (`ref=2`) on `name=2 Avenue West`.
    expect(written('2', '2 Avenue West')).toBe('Turn right onto 2/2 Avenue West.');
    expect(written('7', '7 Street')).toBe('Turn right onto 7/7 Street.');
  });

  it('still writes the number once when the name is the route', () => {
    expect(written('401', 'Highway 401 Express')).toBe('Turn right onto Highway 401 Express.');
    expect(written('20', 'Regional Road 20')).toBe('Turn right onto Regional Road 20.');
    expect(written('10', '10 Side Road')).toBe('Turn right onto 10 Side Road.');
  });
});

describe('a closure in the other direction', () => {
  // A closure of the northbound side only.
  const barrier: PlacedBarrier = {
    exclusion: { heading: 0, heading_tolerance: 5, lat: 51, lon: -114 },
    fingerprint: { names: [], shape: '', way_id: 1 },
    headings: [0],
    point: [-114, 51],
  };

  it('is not crossed by a southbound route whose last point repeats beside it', () => {
    const arrival: [number, number] = [-114, 50.99999];
    expect(routeCrossesBarrier([[-114, 51.001], arrival, arrival], barrier)).toBe(false);
    expect(routeCrossesBarrier([arrival, arrival, [-114, 51.001]], barrier)).toBe(true);
  });
});

describe('DriveBC cameras while DriveBC is down', () => {
  const csv = [
    'id,camName,links_camDetailsPage,links_imageURL,highway_number,caption,orientation,latitude,longitude',
    '532,Lake Country - N,https://www.drivebc.ca/cameras/532,https://www.drivebc.ca/images/532.jpg,97,Highway 97 looking north,N,50.057111,-119.407653',
  ].join('\n');

  function cameras() {
    const state = { fetches: 0, now: Date.parse('2026-12-22T12:00:00Z'), offline: false };
    const provider = createDriveBcTrafficCameraProvider({
      cacheTtlMs: 1_000,
      clock: () => state.now,
      fetchImplementation: () => {
        state.fetches += 1;
        return Promise.resolve(new Response(csv, { status: state.offline ? 503 : 200 }));
      },
      maximumStaleMs: 90_000,
    });
    return { provider, state };
  }

  it('serves the marked older copy without asking again for a minute, then recovers', async () => {
    const { provider, state } = cameras();
    await provider.getCameras();
    state.offline = true;
    state.now += 1_001;
    for (let request = 0; request < 5; request += 1) {
      expect(await provider.getCameras()).toMatchObject({ degraded: true, stale: true });
      state.now += 1_000;
    }
    expect(state.fetches).toBe(2);

    state.offline = false;
    state.now += 60_000;
    expect(await provider.getCameras()).toMatchObject({ degraded: false, stale: false });
    expect(state.fetches).toBe(3);
  });

  it('never serves a copy past its age limit while it waits to retry', async () => {
    const { provider, state } = cameras();
    await provider.getCameras();
    state.offline = true;
    state.now += 80_000;
    expect(await provider.getCameras()).toMatchObject({ stale: true });
    state.now += 10_001;
    await expect(provider.getCameras()).rejects.toBeInstanceOf(DriveBcTrafficCameraProviderError);
    expect(state.fetches).toBe(2);
  });
});
