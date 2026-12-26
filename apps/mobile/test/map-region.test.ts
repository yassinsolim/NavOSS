import { describe, expect, it } from 'vitest';

import { mapRegionForCoordinate } from '../src/features/map/map-region.js';

describe('map region', () => {
  it('selects regional context without a Calgary default', () => {
    expect(mapRegionForCoordinate({ latitude: 49.888, longitude: -119.496 })).toBe('kelowna-bc');
    expect(mapRegionForCoordinate({ latitude: 43.6532, longitude: -79.3832 })).toBe('ontario');
    expect(mapRegionForCoordinate({ latitude: 45.4215, longitude: -75.6972 })).toBe('ontario');
    expect(mapRegionForCoordinate({ latitude: 48.3809, longitude: -89.2477 })).toBe('ontario');
    expect(mapRegionForCoordinate({ latitude: 42.3149, longitude: -83.0364 })).toBe('ontario');
    expect(mapRegionForCoordinate({ latitude: 46.5219, longitude: -84.3461 })).toBe('ontario');
    // Gatineau is across the Ottawa River: Quebec, not Ontario (StatCan boundary).
    expect(mapRegionForCoordinate({ latitude: 45.4295, longitude: -75.7096 })).toBe('quebec');
    expect(mapRegionForCoordinate({ latitude: 45.5019, longitude: -73.5674 })).toBe('quebec');
    expect(mapRegionForCoordinate({ latitude: 51.0447, longitude: -114.0719 })).toBe('calgary-ab');
    expect(mapRegionForCoordinate({ latitude: 41.8781, longitude: -87.6298 })).toBe('illinois');
    expect(mapRegionForCoordinate({ latitude: 46.7867, longitude: -92.1005 })).toBe('minnesota');
    // Buffalo, Detroit and Sault Ste. Marie, Michigan, each across a river from Ontario.
    expect(mapRegionForCoordinate({ latitude: 42.8864, longitude: -78.8784 })).toBe('new-york');
    expect(mapRegionForCoordinate({ latitude: 42.3314, longitude: -83.0458 })).toBe('michigan');
    expect(mapRegionForCoordinate({ latitude: 46.4953, longitude: -84.3453 })).toBe('michigan');
    expect(mapRegionForCoordinate({ latitude: 19.4326, longitude: -99.1332 })).toBe('mexico-city');
    // Saint-Pierre is French, between two Canadian coasts.
    expect(mapRegionForCoordinate({ latitude: 46.78, longitude: -56.18 })).toBe('other');
    expect(mapRegionForCoordinate(undefined)).toBe('other');
  });

  it('shows provincial context outside the local overlays without claiming province-wide overlays', () => {
    expect(mapRegionForCoordinate({ latitude: 53.5461, longitude: -113.4938 })).toBe('alberta');
    expect(mapRegionForCoordinate({ latitude: 49.2827, longitude: -123.1207 })).toBe(
      'british-columbia',
    );
    expect(mapRegionForCoordinate({ latitude: 48.4284, longitude: -123.3656 })).toBe(
      'british-columbia',
    );
  });
});
