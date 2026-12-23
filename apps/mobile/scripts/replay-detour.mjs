/**
 * Fixes that leave a route at a right angle: from `b`, 90° right of the direction `a` to `b`, one
 * every `spacingMeters` up to `lengthMeters`. Points are `[longitude, latitude]`. A degree of
 * longitude is shorter than one of latitude away from the equator, so the turn is made in metres.
 */
export function detourFixes(a, b, lengthMeters, spacingMeters) {
  const metersPerLatitude = (6_371_000 * Math.PI) / 180;
  const metersPerLongitude = metersPerLatitude * Math.cos((b[1] * Math.PI) / 180);
  const east = (b[0] - a[0]) * metersPerLongitude;
  const north = (b[1] - a[1]) * metersPerLatitude;
  const length = Math.hypot(east, north);
  if (length === 0) return [];
  const fixes = [];
  for (let along = spacingMeters; along <= lengthMeters; along += spacingMeters) {
    fixes.push([
      b[0] + ((north / length) * along) / metersPerLongitude,
      b[1] - ((east / length) * along) / metersPerLatitude,
    ]);
  }
  return fixes;
}
