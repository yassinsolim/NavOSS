import { describe, expect, it } from 'vitest';

import {
  type MapPosition,
  positionAfterPhoneFix,
  positionAfterSnapshot,
} from '../src/features/map/trip-position.js';

const HOME = { latitude: 51.05, longitude: -114.07 };
const ALONG = { latitude: 51.1, longitude: -114.05 };
const FURTHER = { latitude: 51.13, longitude: -114.01 };
const trip = { id: 'trip' };

describe('map position after a navigation snapshot', () => {
  it('follows a simulated drive and returns to the phone when it ends', () => {
    let position: MapPosition = { coordinate: HOME };
    position = positionAfterSnapshot(position, { rawCoordinate: ALONG, trip }, true);
    expect(position.coordinate).toEqual(ALONG);
    position = positionAfterSnapshot(position, { rawCoordinate: FURTHER, trip }, true);
    expect(position.coordinate).toEqual(FURTHER);
    expect(positionAfterSnapshot(position, {}, false)).toEqual({ coordinate: HOME });
  });

  it('keeps holding when End clears the flag before the last queued fixes arrive', () => {
    let position: MapPosition = { coordinate: HOME };
    position = positionAfterSnapshot(position, { rawCoordinate: ALONG, trip }, true);
    position = positionAfterSnapshot(position, { rawCoordinate: FURTHER, trip }, false);
    expect(positionAfterSnapshot(position, {}, false)).toEqual({ coordinate: HOME });
  });

  it('knows no position after a simulated drive when it knew none before', () => {
    const during = positionAfterSnapshot(
      { coordinate: undefined },
      { rawCoordinate: ALONG, trip },
      true,
    );
    expect(positionAfterSnapshot(during, {}, false).coordinate).toBeUndefined();
  });

  it('returns to a fix the phone found during the simulated drive', () => {
    let position = positionAfterSnapshot(
      { coordinate: HOME },
      { rawCoordinate: ALONG, trip },
      true,
    );
    position = positionAfterPhoneFix(position, FURTHER);
    expect(positionAfterSnapshot(position, {}, false)).toEqual({ coordinate: FURTHER });
  });

  it('keeps the last fix of a real trip after it ends', () => {
    const during = positionAfterSnapshot(
      { coordinate: HOME },
      { rawCoordinate: ALONG, trip },
      false,
    );
    expect(positionAfterSnapshot(during, {}, false)).toBe(during);
    expect(during).toEqual({ coordinate: ALONG });
  });
});
