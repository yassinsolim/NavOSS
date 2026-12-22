import { expect, it } from 'vitest';

import { createValhallaMapMatcher } from '../src/traffic/map-matcher.js';
import { DRIVE } from './traffic-fixture.js';

it('walks a route over a road without a speed limit', async () => {
  // Valhalla writes the text "unlimited" instead of a number where OpenStreetMap has maxspeed=none.
  const recorded = JSON.stringify(DRIVE.walkResponse);
  const unlimited = recorded.replace('"speed_limit":50', '"speed_limit":"unlimited"');
  expect(unlimited).not.toBe(recorded);
  const walk = (body: string) =>
    createValhallaMapMatcher({
      endpoint: 'http://valhalla.test/trace_attributes',
      fetchImplementation: () => Promise.resolve(new Response(body)),
    }).walkRoute(DRIVE.route.geometry);

  const edges = await walk(unlimited);
  expect(edges?.length).toBeGreaterThan(1);
  expect(edges).toEqual(await walk(recorded));
});
