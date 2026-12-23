import { describe, expect, it } from 'vitest';

import { detourFixes } from '../scripts/replay-detour.mjs';

const radians = (degrees) => (degrees * Math.PI) / 180;

/** Great-circle distance, independent of the flat-earth step the helper takes. */
function meters(a, b) {
  const h =
    Math.sin(radians(b[1] - a[1]) / 2) ** 2 +
    Math.cos(radians(a[1])) * Math.cos(radians(b[1])) * Math.sin(radians(b[0] - a[0]) / 2) ** 2;
  return 12_742_000 * Math.asin(Math.sqrt(h));
}

const corner = [-114.07, 51.05];

describe('the replay detour', () => {
  it.each([
    ['north', [-114.07, 51.0498], [1, 0]],
    ['east', [-114.0703, 51.05], [0, -1]],
    ['south', [-114.07, 51.0502], [-1, 0]],
    ['north-east', [-114.0703, 51.0498], [1, -1]],
  ])('heading %s, leaves to the right for the distance asked', (_, before, [east, north]) => {
    const fixes = detourFixes(before, corner, 100, 20);
    expect(fixes).toHaveLength(5);
    const end = fixes.at(-1);
    expect(meters(corner, end)).toBeCloseTo(100, 0);
    expect(Math.sign(Math.round((end[0] - corner[0]) * 1e7))).toBe(east);
    expect(Math.sign(Math.round((end[1] - corner[1]) * 1e7))).toBe(north);
  });

  it('is perpendicular to a diagonal heading on the ground', () => {
    const before = [-114.0703, 51.0498];
    const end = detourFixes(before, corner, 100, 100)[0];
    expect(meters(before, end)).toBeCloseTo(Math.hypot(meters(before, corner), 100), 0);
  });
});
