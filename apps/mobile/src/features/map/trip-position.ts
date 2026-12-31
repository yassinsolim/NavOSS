import type { Coordinate } from '@navoss/contracts';

/** The position the map uses, and the phone's real one while a simulated drive stands in for it. */
export interface MapPosition {
  coordinate: Coordinate | undefined;
  /** Set during a simulated drive; `coordinate` is undefined when the phone's was not known. */
  held?: { coordinate: Coordinate | undefined; tripId: string } | undefined;
}

/**
 * The position after a navigation snapshot. A trip's fixes move it, simulated ones included, so
 * the map follows an Android simulated drive. But a simulated fix is not where the phone is: the
 * real position is held for the length of that trip and comes back when it ends.
 *
 * `simulated` is the native flag now, which End clears before the trip's last queued snapshots
 * arrive, so a hold lasts as long as its trip rather than the flag.
 */
export function positionAfterSnapshot(
  position: MapPosition,
  snapshot: { rawCoordinate?: Coordinate; trip?: { id: string } },
  simulated: boolean,
): MapPosition {
  const { held } = position;
  const { rawCoordinate, trip } = snapshot;
  if (trip !== undefined && (simulated || trip.id === held?.tripId)) {
    return {
      coordinate: rawCoordinate ?? position.coordinate,
      held: {
        coordinate: held === undefined ? position.coordinate : held.coordinate,
        tripId: trip.id,
      },
    };
  }
  if (held !== undefined) return { coordinate: rawCoordinate ?? held.coordinate };
  return rawCoordinate === undefined ? position : { coordinate: rawCoordinate };
}

/** The position after a fix from the phone's own location, which is real whatever the trip is. */
export function positionAfterPhoneFix(position: MapPosition, coordinate: Coordinate): MapPosition {
  return position.held === undefined
    ? { coordinate }
    : { coordinate, held: { ...position.held, coordinate } };
}
