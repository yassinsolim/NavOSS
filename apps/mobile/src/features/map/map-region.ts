import {
  CALGARY_REGION_BOUNDS,
  isCoordinateInBounds,
  KELOWNA_REGION_BOUNDS,
  provinceForCoordinate,
  type Coordinate,
  type GeographicBounds,
} from '@navoss/contracts';

// Regional context for overlays and time zones. Province ids come from the shared registry, not a
// second client-only region enum. Search and route eligibility never come from here: they follow
// the coverage the server declares (`lib/server-config.ts`).
export type MapRegion = string;

export function mapRegionForCoordinate(coordinate: Coordinate | undefined): MapRegion {
  if (coordinate === undefined) return 'other';
  if (isCoordinateInBounds(coordinate, KELOWNA_REGION_BOUNDS)) return 'kelowna-bc';
  if (isCoordinateInBounds(coordinate, CALGARY_REGION_BOUNDS)) return 'calgary-ab';
  // The registered province or state, whether or not the server serves it.
  return provinceForCoordinate(coordinate)?.area.id ?? 'other';
}

export const TORONTO_CAMERA_BOUNDS: GeographicBounds = {
  northEast: { latitude: 43.86, longitude: -79.1 },
  southWest: { latitude: 43.58, longitude: -79.64 },
};
