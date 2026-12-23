import { describe, expect, it, vi } from 'vitest';

vi.mock('../modules/navoss-navigation/index.js', () => ({
  default: {
    setHomeDestination: vi.fn(),
    setWorkDestination: vi.fn(),
  },
}));

import NavOSSNavigation from '../modules/navoss-navigation/index.js';
import {
  freeDriveFixFromLocation,
  isLiveFreeDriveFix,
} from '../src/features/map/free-drive-vehicle.js';
import {
  locationObjectFromIdleFix,
  nativeDestinationToSearchResult,
  setHomeDestination,
  setWorkDestination,
} from '../src/features/navigation/native-navigation.js';

const nativeDestination = {
  category: 'poi' as const,
  id: 'place:1',
  label: 'Office',
  latitude: 51.05,
  longitude: -114.08,
  name: 'Work',
};

describe('saved destination bridge', () => {
  it('converts a native destination to a selectable map place', () => {
    expect(nativeDestinationToSearchResult(nativeDestination)).toEqual({
      category: 'poi',
      center: { latitude: 51.05, longitude: -114.08 },
      confidence: 1,
      id: 'place:1',
      label: 'Office',
      name: 'Work',
    });
  });

  it('defaults older category-less destination records to landmarks', () => {
    const { category: _category, ...legacyDestination } = nativeDestination;
    expect(nativeDestinationToSearchResult(legacyDestination).category).toBe('landmark');
  });

  it('sets and clears Home and Work using native records', () => {
    const place = nativeDestinationToSearchResult(nativeDestination);

    setHomeDestination(place);
    setWorkDestination(undefined);

    expect(NavOSSNavigation.setHomeDestination).toHaveBeenCalledWith(nativeDestination);
    expect(NavOSSNavigation.setWorkDestination).toHaveBeenCalledWith(null);
  });
});

// Android without Google Play services reads location from the platform LocationManager instead of
// expo-location; its fixes must reach the map with the same mock flag.
describe('LocationManager fixes', () => {
  const nativeFix = {
    accuracy: 5,
    heading: 90,
    latitude: 51.0447,
    longitude: -114.0719,
    mocked: false,
    speed: 10,
    timestamp: 1_800_000_000_000,
  };

  it("keep Android's mock flag, so a mock-location app's fix is never drawn as the vehicle", () => {
    const mocked = locationObjectFromIdleFix({ ...nativeFix, mocked: true });
    expect(mocked.mocked).toBe(true);
    expect(isLiveFreeDriveFix(freeDriveFixFromLocation(mocked), nativeFix.timestamp)).toBe(false);
    const real = locationObjectFromIdleFix(nativeFix);
    expect(isLiveFreeDriveFix(freeDriveFixFromLocation(real), nativeFix.timestamp)).toBe(true);
  });

  it('read as the expo-location object the map takes from Expo', () => {
    expect(locationObjectFromIdleFix({ ...nativeFix, heading: null, speed: null })).toEqual({
      coords: {
        accuracy: 5,
        altitude: null,
        altitudeAccuracy: null,
        heading: null,
        latitude: 51.0447,
        longitude: -114.0719,
        speed: null,
      },
      mocked: false,
      timestamp: 1_800_000_000_000,
    });
  });
});
