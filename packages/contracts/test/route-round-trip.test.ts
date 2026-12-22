import { describe, expect, it } from 'vitest';

import { RouteRequestSchema, RouteRequestV2Schema } from '../src/index.js';

const hotel = { latitude: 51.0447, longitude: -114.0719 };
const zoo = { latitude: 51.0458, longitude: -114.0236 };

describe.each([
  ['v1', RouteRequestSchema],
  ['v2', RouteRequestV2Schema],
])('%s round trips', (_version, schema) => {
  it('accepts a trip that returns to its start after a stop', () => {
    const result = schema.safeParse({ origin: hotel, waypoints: [zoo], destination: hotel });

    expect(result.error?.issues).toBeUndefined();
  });

  it.each([
    ['no stop between start and end', undefined, hotel],
    ['a stop at the start', [hotel], zoo],
    ['a stop at the end', [zoo], zoo],
    ['a round trip that repeats its stop', [zoo, zoo], hotel],
  ])('still rejects %s', (_case, waypoints, destination) => {
    const result = schema.safeParse({ origin: hotel, waypoints, destination });

    expect(result.error?.issues.map(({ message }) => message)).toEqual([
      'consecutive route locations must be different',
    ]);
  });
});
