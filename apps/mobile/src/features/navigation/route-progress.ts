import {
  CALGARY_TRAVEL_TIMES_SOURCE_ID,
  COMMUNITY_TRAFFIC_SOURCE_ID,
  type Coordinate,
  type RouteAlternativeV2,
  type RouteResponseV2,
  type RouteTrafficSource,
} from '@navoss/contracts';

import { deviceDateTimeFormat } from '../../lib/device-time-format';
import { readableRoadName } from './instruction-text';

const EARTH_RADIUS_METERS = 6_371_000;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

function distanceMeters(
  coordinate: Coordinate,
  position: [longitude: number, latitude: number],
): number {
  const latitudeDelta = toRadians(position[1] - coordinate.latitude);
  const longitudeDelta = toRadians(position[0] - coordinate.longitude);
  const originLatitude = toRadians(coordinate.latitude);
  const destinationLatitude = toRadians(position[1]);
  const haversine =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(originLatitude) * Math.cos(destinationLatitude) * Math.sin(longitudeDelta / 2) ** 2;

  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.sqrt(haversine));
}

function remainingStepFraction(
  coordinate: Coordinate,
  geometry: RouteAlternativeV2['geometry'],
): number {
  const latitudeScale = Math.cos(toRadians(coordinate.latitude));
  let closestDistanceSquared = Number.POSITIVE_INFINITY;
  let closestSegmentIndex = 0;
  let closestSegmentProgress = 0;
  const segmentLengths: number[] = [];

  for (let index = 0; index < geometry.length - 1; index += 1) {
    const start = geometry[index];
    const end = geometry[index + 1];

    const startX = (start[0] - coordinate.longitude) * latitudeScale;
    const startY = start[1] - coordinate.latitude;
    const segmentX = (end[0] - start[0]) * latitudeScale;
    const segmentY = end[1] - start[1];
    const segmentLengthSquared = segmentX ** 2 + segmentY ** 2;
    const segmentProgress =
      segmentLengthSquared === 0
        ? 0
        : Math.max(0, Math.min(1, -(startX * segmentX + startY * segmentY) / segmentLengthSquared));
    const projectedX = startX + segmentX * segmentProgress;
    const projectedY = startY + segmentY * segmentProgress;
    const projectedDistanceSquared = projectedX ** 2 + projectedY ** 2;

    segmentLengths.push(
      distanceMeters({ latitude: start[1], longitude: start[0] }, [end[0], end[1]]),
    );
    if (projectedDistanceSquared < closestDistanceSquared) {
      closestDistanceSquared = projectedDistanceSquared;
      closestSegmentIndex = index;
      closestSegmentProgress = segmentProgress;
    }
  }

  const totalLength = segmentLengths.reduce((sum, length) => sum + length, 0);
  if (totalLength === 0) {
    return 1;
  }

  const completedLength =
    segmentLengths.slice(0, closestSegmentIndex).reduce((sum, length) => sum + length, 0) +
    (segmentLengths[closestSegmentIndex] ?? 0) * closestSegmentProgress;
  return Math.max(0, Math.min(1, (totalLength - completedLength) / totalLength));
}

const routeVertexMeters = new WeakMap<RouteAlternativeV2['geometry'], Float64Array>();

/**
 * Metres along a route to each of its vertices. Measured once per geometry: a route keeps its
 * geometry array for the whole trip, and measuring it again on every location fix is a haversine
 * per vertex (30,000 of them from Toronto to Vancouver).
 */
function vertexMeters(geometry: RouteAlternativeV2['geometry']): Float64Array {
  const known = routeVertexMeters.get(geometry);
  if (known !== undefined) return known;

  const along = new Float64Array(geometry.length);
  for (let index = 1; index < geometry.length; index += 1) {
    const start = geometry[index - 1];
    along[index] =
      along[index - 1] +
      distanceMeters({ latitude: start[1], longitude: start[0] }, geometry[index]);
  }
  routeVertexMeters.set(geometry, along);
  return along;
}

export function getRemainingRouteGeometry(
  route: RouteAlternativeV2,
  routeProgress: number,
  matchedCoordinate?: Coordinate,
): RouteAlternativeV2['geometry'] {
  const geometry = route.geometry;
  const along = vertexMeters(geometry);
  const segmentCount = Math.max(0, geometry.length - 1);
  const totalLength = segmentCount === 0 ? 0 : along[segmentCount];
  // Progress that is not a number draws the whole route rather than a line from nowhere.
  const progress = Number.isFinite(routeProgress) ? Math.max(0, Math.min(1, routeProgress)) : 0;
  const completedLength = progress * totalLength;

  if (segmentCount === 0) {
    const destination = geometry.at(-1) ?? [0, 0];
    const firstPosition: [longitude: number, latitude: number] =
      matchedCoordinate === undefined
        ? destination
        : [matchedCoordinate.longitude, matchedCoordinate.latitude];
    return [firstPosition, destination];
  }

  // The first segment that ends at or beyond the completed length.
  let index = 0;
  let upper = segmentCount - 1;
  while (index < upper) {
    const middle = (index + upper) >> 1;
    if (along[middle + 1] < completedLength) index = middle + 1;
    else upper = middle;
  }

  const remaining = geometry.slice(index);
  if (matchedCoordinate !== undefined) {
    remaining[0] = [matchedCoordinate.longitude, matchedCoordinate.latitude];
    return remaining;
  }
  const start = geometry[index];
  const end = geometry[index + 1];
  const segmentLength = along[index + 1] - along[index];
  const segmentProgress =
    segmentLength === 0
      ? 0
      : Math.max(0, Math.min(1, (completedLength - along[index]) / segmentLength));
  remaining[0] = [
    start[0] + (end[0] - start[0]) * segmentProgress,
    start[1] + (end[1] - start[1]) * segmentProgress,
  ];
  return remaining;
}

export function findNearestStepIndex(route: RouteAlternativeV2, coordinate: Coordinate): number {
  let nearestStepIndex = 0;
  let nearestDistance = Number.POSITIVE_INFINITY;

  route.steps.forEach((step, stepIndex) => {
    step.geometry.forEach((position) => {
      const candidateDistance = distanceMeters(coordinate, position);
      if (candidateDistance < nearestDistance) {
        nearestDistance = candidateDistance;
        nearestStepIndex = stepIndex;
      }
    });
  });

  return nearestStepIndex;
}

export function getRemainingRouteSummary(
  route: RouteAlternativeV2,
  stepIndex: number,
  coordinate?: Coordinate,
): { distanceMeters: number; durationSeconds: number } {
  const currentStepIndex = Math.max(0, Math.min(stepIndex, route.steps.length - 1));
  const currentStep = route.steps[currentStepIndex];
  const remainingFraction =
    coordinate === undefined ? 1 : remainingStepFraction(coordinate, currentStep.geometry);

  return route.steps.slice(currentStepIndex).reduce(
    (summary, step) => ({
      distanceMeters:
        summary.distanceMeters +
        step.distanceMeters * (step === currentStep ? remainingFraction : 1),
      durationSeconds:
        summary.durationSeconds +
        step.durationSeconds * (step === currentStep ? remainingFraction : 1),
    }),
    { distanceMeters: 0, durationSeconds: 0 },
  );
}

export function getRemainingStepSummary(
  route: RouteAlternativeV2,
  stepIndex: number,
  coordinate?: Coordinate,
): { distanceMeters: number; durationSeconds: number } {
  const currentStepIndex = Math.max(0, Math.min(stepIndex, route.steps.length - 1));
  const currentStep = route.steps[currentStepIndex];
  const remainingFraction =
    coordinate === undefined ? 1 : remainingStepFraction(coordinate, currentStep.geometry);
  return {
    distanceMeters: currentStep.distanceMeters * remainingFraction,
    durationSeconds: currentStep.durationSeconds * remainingFraction,
  };
}

export function getUpcomingGuidanceStep(
  route: RouteAlternativeV2,
  traversedStepIndex: number,
): RouteAlternativeV2['steps'][number] | undefined {
  const currentStepIndex = Math.max(0, Math.min(traversedStepIndex, route.steps.length - 1));
  return route.steps[Math.min(currentStepIndex + 1, route.steps.length - 1)];
}

/// The road a maneuver joins, or an empty string when its instruction already names it. Routing
/// instructions usually read "Turn left onto <road>", and repeating the road below is noise.
export function distinctRoadName(instruction: string, roadName: string): string {
  const road = roadName.trim();
  if (road.length === 0) return '';
  return instruction.toLocaleLowerCase('en-CA').includes(road.toLocaleLowerCase('en-CA'))
    ? ''
    : road;
}

export interface UpcomingManeuver {
  /// Live distance to the next maneuver; for later rows, the length of the leg leading into it.
  distanceMeters: number;
  instruction: string;
  maneuverModifier?: string;
  maneuverType: string;
  /// Empty when the instruction already names the road.
  roadName: string;
  stepIndex: number;
}

/// Every maneuver still ahead, starting with the one `getUpcomingGuidanceStep` announces.
export function getUpcomingManeuvers(
  route: RouteAlternativeV2,
  traversedStepIndex: number,
  distanceToNextManeuverMeters: number,
): UpcomingManeuver[] {
  const lastStepIndex = route.steps.length - 1;
  if (lastStepIndex < 0) return [];
  const currentStepIndex = Math.max(0, Math.min(traversedStepIndex, lastStepIndex));
  const nextStepIndex = Math.min(currentStepIndex + 1, lastStepIndex);
  const maneuvers: UpcomingManeuver[] = [];
  for (let stepIndex = nextStepIndex; stepIndex <= lastStepIndex; stepIndex += 1) {
    const step = route.steps[stepIndex];
    maneuvers.push({
      distanceMeters:
        stepIndex === nextStepIndex
          ? Math.max(0, distanceToNextManeuverMeters)
          : route.steps[stepIndex - 1].distanceMeters,
      instruction: step.instruction,
      ...(step.maneuverModifier === undefined ? {} : { maneuverModifier: step.maneuverModifier }),
      maneuverType: step.maneuverType,
      roadName: distinctRoadName(step.instruction, step.roadName),
      stepIndex,
    });
  }
  return maneuvers;
}

const HOURS_PER_DAY = 24;
const WHOLE_KILOMETRES = new Intl.NumberFormat('en-CA', { maximumFractionDigits: 0 });

export function formatDuration(durationSeconds: number): string {
  const minutes = Math.max(1, Math.round(durationSeconds / 60));
  if (minutes < 60) {
    return `${String(minutes)} min`;
  }

  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (hours >= HOURS_PER_DAY) {
    // Minutes are noise on a multi-day trip: whole days and hours.
    const totalHours = Math.round(minutes / 60);
    const days = Math.floor(totalHours / HOURS_PER_DAY);
    const remainingHours = totalHours % HOURS_PER_DAY;
    const dayText = `${String(days)} ${days === 1 ? 'day' : 'days'}`;
    return remainingHours === 0 ? dayText : `${dayText} ${String(remainingHours)} hr`;
  }
  return remainingMinutes === 0
    ? `${String(hours)} hr`
    : `${String(hours)} hr ${String(remainingMinutes)} min`;
}

export function formatTrafficDelay(delaySeconds: number): string | undefined {
  const minutes = Math.round(Math.max(0, delaySeconds) / 60);
  return minutes < 1 ? undefined : `+${String(minutes)} min traffic`;
}

/** "350 m", "1.0 km", "9.4 km", then whole kilometres from 10 km: "4,392 km". */
export function formatDistance(distanceMetersValue: number): string {
  // Decide the unit from the rounded value: 995 m rounds to 1,000 and reads "1.0 km", and the
  // tenths round half up like the CarPlay label (`navOSSCarPlayDistanceLabel`) so both agree.
  const tens = Math.round(distanceMetersValue / 10) * 10;
  if (tens < 1_000) {
    return `${String(Math.max(10, tens))} m`;
  }

  const tenths = Math.round(distanceMetersValue / 100) / 10;
  return tenths < 10
    ? `${tenths.toFixed(1)} km`
    : `${WHOLE_KILOMETRES.format(distanceMetersValue / 1_000)} km`;
}

/** "8:53 a.m." today; "Tue 8:53 a.m." later this week; "Nov 23 8:53 a.m." beyond it. */
// Device-local and reused (see `deviceDateTimeFormat`): rebuilt per call these stall a guidance
// render on Android, but built once for good they would keep the zone the app launched in.
const CLOCK_TIME = { hour: 'numeric', minute: '2-digit' } as const;
const WEEKDAY = { weekday: 'short' } as const;
const MONTH_DAY = { day: 'numeric', month: 'short' } as const;

function formatDeviceTime(options: Intl.DateTimeFormatOptions, value: Date): string {
  return deviceDateTimeFormat('en-CA', options).format(value);
}

export function formatArrivalTime(durationSeconds: number, now: Date = new Date()): string {
  const arrival = new Date(now.getTime() + durationSeconds * 1_000);
  const time = formatDeviceTime(CLOCK_TIME, arrival);
  if (arrival.toDateString() === now.toDateString()) return time;
  const withinWeek = arrival.getTime() - now.getTime() < 6 * HOURS_PER_DAY * 3_600_000;
  const day = formatDeviceTime(withinWeek ? WEEKDAY : MONTH_DAY, arrival);
  return `${day} ${time}`;
}

export function buildEtaShareMessage(
  destinationName: string,
  durationSeconds: number,
  distanceMetersValue: number,
  now: Date = new Date(),
): string {
  return `I'm heading to ${destinationName}. ETA ${formatArrivalTime(durationSeconds, now)} (${formatDuration(durationSeconds)}, ${formatDistance(distanceMetersValue)}).`;
}

export function routeViaLabel(route: RouteAlternativeV2): string {
  const roadDistances = new Map<string, number>();

  route.steps.forEach((step) => {
    const roadName = readableRoadName(step.roadName);
    if (roadName.length === 0) {
      return;
    }

    roadDistances.set(roadName, (roadDistances.get(roadName) ?? 0) + step.distanceMeters);
  });

  const majorRoads = [...roadDistances.entries()]
    .filter(([, distance]) => distance >= 500)
    .sort((left, right) => right[1] - left[1])
    .slice(0, 2)
    .map(([roadName]) => roadName);

  return majorRoads.length === 0 ? 'Direct route' : `via ${majorRoads.join(' / ')}`;
}

/**
 * When community traffic was last updated, from the publication boundaries the server stated:
 * "updated" the oldest of them. A boundary is when the server published speeds, not when anyone
 * drove: the driving behind it can be up to the cohort window (15 minutes) older, so this never
 * reads as an observation time. Undefined when no time was stated or none could be read.
 */
export function communityTrafficUpdated(
  boundaries: readonly (string | undefined)[],
): string | undefined {
  const times = boundaries
    .map((boundary) => Date.parse(boundary ?? ''))
    .filter((time) => Number.isFinite(time));
  if (times.length === 0) return undefined;
  return `updated ${formatDeviceTime(CLOCK_TIME, new Date(Math.min(...times)))}`;
}

/**
 * How fresh a route's traffic is: "updated" at the oldest publication boundary the server applied
 * to it (`traffic.oldestObservedAt`; for City of Calgary traffic, the City's last update of its
 * travel times), never the time of the route request. Undefined when the server did not say (an
 * older server), or said something unreadable.
 */
export function routeTrafficFreshness(
  traffic: RouteAlternativeV2['traffic'] | undefined,
): string | undefined {
  return communityTrafficUpdated([traffic?.oldestObservedAt]);
}

/**
 * Whether the route's traffic source measured any of this route: a congestion segment other than
 * `unknown`, or a delay. Decided from what a trip restored by the navigation core also has (the
 * server's `observedFraction` is rounded to hundredths and is not kept), and the same rule as
 * CarPlay's `navOSSTrafficSourceMeasured`.
 */
function routeHasSourcedTraffic(
  route: Pick<RouteAlternativeV2, 'congestion' | 'traffic'> | undefined,
): boolean {
  return (
    route?.congestion?.some((level) => level !== 'unknown') === true ||
    (route?.traffic?.delaySeconds ?? 0) > 0
  );
}

/**
 * What VoiceOver reads for a route choice: what the route is (the fastest by duration, as the
 * server labelled it, or simply a route), its time, length and roads, and its traffic delay and
 * freshness whenever it has sourced traffic, a free-flowing one included. City of Calgary
 * traffic is named as such, since it covers main roads only. Whether it is the chosen route is
 * the card's selected state, not part of its name.
 */
export function routeChoiceAccessibilityLabel(
  route: RouteAlternativeV2,
  trafficSource?: RouteTrafficSource,
): string {
  const delay = formatTrafficDelay(route.traffic?.delaySeconds ?? 0);
  const freshness = routeTrafficFreshness(route.traffic);
  const traffic =
    trafficSource?.id === CALGARY_TRAVEL_TIMES_SOURCE_ID
      ? 'City of Calgary main-road traffic'
      : 'traffic';
  return [
    `${route.label === 'fastest' ? 'Fastest route' : 'Route'}, ${formatDuration(route.durationSeconds)}`,
    formatDistance(route.distanceMeters),
    routeViaLabel(route),
    ...(delay === undefined ? [] : [delay]),
    ...(freshness === undefined ? [] : [`${traffic} ${freshness}`]),
  ].join(', ');
}

/** The traffic line of a route the City of Calgary measures none of. */
const NO_CITY_TRAFFIC_ON_ROUTE = 'No City of Calgary traffic data on this route';

/**
 * What the route says about traffic, stated as it is. Provider traffic reads "Live traffic" (or
 * its delay). Community and City of Calgary traffic are credited with the server's own
 * attribution ("Traffic on main roads from The City of Calgary" states the City's limit itself),
 * only on a route the source measured, with how fresh it is when the server says. Everything
 * else reads "No live traffic".
 */
export function routeTrafficLabel(
  source: RouteResponseV2['source'] | undefined,
  route: Pick<RouteAlternativeV2, 'congestion' | 'traffic'> | undefined,
): string {
  if (source?.traffic !== 'live') return 'No live traffic';
  const { trafficSource } = source;
  if (trafficSource !== undefined) {
    if (!routeHasSourcedTraffic(route)) {
      switch (trafficSource.id) {
        case COMMUNITY_TRAFFIC_SOURCE_ID:
          return 'No live traffic on this route';
        case CALGARY_TRAVEL_TIMES_SOURCE_ID:
          return NO_CITY_TRAFFIC_ON_ROUTE;
      }
    }
    const freshness = routeTrafficFreshness(route?.traffic);
    return freshness === undefined
      ? trafficSource.attribution
      : `${trafficSource.attribution} · ${freshness}`;
  }
  return formatTrafficDelay(route?.traffic?.delaySeconds ?? 0) ?? 'Live traffic';
}
