import { NativeModule, requireNativeModule } from 'expo';

/**
 * What the native module really does. iOS reports every flag true; Android reports false for
 * what its engine does not deliver yet, and JavaScript must not present those features.
 */
export interface NativeNavigationCapabilities {
  arrivalDetection: boolean;
  backgroundLocation: boolean;
  carPlayTripBridge: boolean;
  /** Community road reports bridge (`submitCommunityReport` …). Absent on older native builds. */
  communityReports?: true;
  /** "Share traffic speeds" uploader. Absent on older native builds. */
  communityTraffic?: true;
  courseMatching: boolean;
  deadReckoning: boolean;
  geometryGuidance: boolean;
  implementation: 'native-android' | 'native-ios';
  nativeSafetyCameraAlerts: boolean;
  offRouteDetection: boolean;
  replayInput: boolean;
  rerouteConsent: boolean;
  routeContinuity: boolean;
  routeMatching: boolean;
  safetyCameraAnnouncements: boolean;
  speedingWarning: boolean;
  version: 11;
}

/**
 * How native navigation recovers once the driver leaves the selected route. NavOSS never swaps
 * routes merely to save time.
 * - `adaptive`: install the fastest replacement automatically.
 * - `ask-first`: offer `rerouteProposal`; it is withdrawn if the driver returns to the route and
 *   replaced by an automatic recovery if unanswered for `respondWithinSeconds` while off route.
 * - `keep-route`: route back onto the selected route ahead of the vehicle, never behind it.
 */
export type NativeRerouteMode = 'adaptive' | 'ask-first' | 'keep-route';

export type NativeSpeedingState = 'over-limit' | 'unknown' | 'within-limit';

export type NativeNavigationAudioMode = 'alerts-only' | 'all-guidance' | 'muted';

export interface NativeNavigationCoordinate {
  latitude: number;
  longitude: number;
}

export interface NativeNavigationDestination extends NativeNavigationCoordinate {
  category?: 'address' | 'landmark' | 'neighborhood' | 'poi' | 'street';
  id: string;
  label: string;
  name: string;
}

export interface NativeDestinationCatalog {
  favorites: NativeNavigationDestination[];
  home?: NativeNavigationDestination;
  recents: NativeNavigationDestination[];
  work?: NativeNavigationDestination;
}

export interface NativeNavigationLocationSample extends NativeNavigationCoordinate {
  courseDegrees?: number;
  horizontalAccuracyMeters?: number;
  speedMetersPerSecond?: number;
  /** Capture time in milliseconds since the Unix epoch. The core refuses a fix without one. */
  timestampMs: number;
}

export interface NativeRerouteProposal {
  createdAtMs: number;
  /** Replacement minus the selected route's remaining distance; positive is longer. */
  distanceDeltaMeters: number;
  distanceMeters: number;
  /** Replacement minus the selected route's remaining duration; positive is slower. */
  durationDeltaSeconds: number;
  durationSeconds: number;
  id: string;
  respondWithinSeconds: number;
  trip: NativeCarPlayTrip;
}

/** Present while the announced camera is still ahead. `sequence` changes per new alert. */
export interface NativeSafetyCameraAlert {
  cameraId: string;
  distanceAheadMeters: number;
  location: string;
  sequence: number;
}

/** The eight structured report types; no police, checkpoint, free text or photos. */
export type NativeCommunityReportType =
  | 'collision'
  | 'construction'
  | 'object-on-road'
  | 'pothole'
  | 'road-closure'
  | 'road-hazard'
  | 'slow-traffic'
  | 'stalled-vehicle';

/**
 * A published community report: grid-snapped position (~55 m × 35 m), five-minute times, no
 * reporter identity. Never official data; never changes a route.
 */
export interface NativeCommunityReport {
  confirmations: number;
  expiresAtMs: number;
  id: string;
  /** Submitted by this installation during this app session (kept in memory only). */
  isOwn: boolean;
  latitude: number;
  longitude: number;
  reportedAtMs: number;
  state: 'confirmed' | 'unconfirmed';
  type: NativeCommunityReportType;
}

/**
 * "Share traffic speeds". `starts-later`: a new installation contributes from the next day
 * (show "Traffic sharing starts tomorrow", not an error). `paused`: the server asked for a
 * five-minute pause. `unavailable` lasts for the current trip.
 */
export type NativeTrafficSharingState =
  | { state: 'off' | 'ready' | 'sharing' | 'starting' }
  | { state: 'paused' | 'starts-later'; untilMs: number }
  | {
      reason: 'not-accepting' | 'offline' | 'rate-limited' | 'rejected' | 'unsupported';
      state: 'unavailable';
    };

export interface NativeCommunityPreferences {
  /** Speak a short alert for a report ahead (still subject to the guidance sound mode). */
  announcesRoadReports: boolean;
  /**
   * "Share road reports": off by default. Until the driver knowingly turns it on, reports stay
   * private drafts and `submitCommunityReport` answers `not-shared` without sending anything.
   */
  sharesRoadReports: boolean;
  /** Off by default; shared with CarPlay settings. */
  sharesTrafficSpeeds: boolean;
}

export interface NativeCommunityState {
  /** This device/build can sign writes (App Attest; DEBUG Simulator builds: development key). */
  canWrite: boolean;
  /** A community installation key id is stored in the Keychain. */
  hasIdentity: boolean;
  preferences: NativeCommunityPreferences;
  /** Active reports known natively (route corridor during guidance plus fetched areas). */
  reports: NativeCommunityReport[];
  /** `features.communityReports` from `/v2/config`; absent until the server answered. */
  reportsLive?: boolean;
  trafficSharing: NativeTrafficSharingState;
}

export type NativeCommunityError =
  | 'already-voted'
  | 'identity-lost'
  | 'invalid-request'
  | 'location-unavailable'
  | 'near-private-place'
  | 'not-found'
  | 'not-shared'
  | 'offline'
  | 'out-of-coverage'
  | 'own-report'
  | 'rate-limited'
  | 'rejected'
  | 'too-far'
  | 'too-new'
  | 'unavailable'
  | 'unsupported';

export type NativeCommunityResult<T extends object = object> =
  ({ ok: true } & T) | { error: NativeCommunityError; ok: false; retryAfterSeconds?: number };

export interface NativeCommunityBounds {
  east: number;
  north: number;
  south: number;
  west: number;
}

/**
 * The phone's own fix backing a vote outside guidance. Native refuses it unless it is at most
 * 15 s old (5 s of clock skew) with horizontal accuracy within 100 m, as for a route origin.
 */
export interface NativeVoteObservation extends NativeNavigationCoordinate {
  horizontalAccuracyMeters: number;
  /** Fix time in milliseconds since the Unix epoch. */
  timestampMs: number;
}

export interface NativeCommunityReportSubmission extends NativeNavigationCoordinate {
  /**
   * Within 400 m of saved Home/Work or the trip's start, destination or stops a report is
   * refused (`near-private-place`) unless the driver explicitly confirmed sharing it.
   */
  confirmNearPrivatePlace?: boolean;
  /** Degrees 0-359, when known. */
  heading?: number;
  type: NativeCommunityReportType;
}

/** A report ahead on the route the driver was alerted to, while still ahead. */
export interface NativeCommunityReportAlert {
  distanceAheadMeters: number;
  reportId: string;
  sequence: number;
  type: NativeCommunityReportType;
}

/**
 * Ask "Still there?" (Present / Not present / Dismiss). Native raises it only after the report
 * is passed and never near a maneuver; Dismiss must call `dismissStillThere` and sends nothing.
 */
export interface NativeStillTherePrompt {
  reportId: string;
  sequence: number;
  type: NativeCommunityReportType;
}

export interface NativeNavigationSnapshot {
  communityReportAlert?: NativeCommunityReportAlert;
  /** Name of the road being driven, from the route's current step, when the route names it. */
  currentRoadName?: string;
  distanceFromRouteMeters?: number;
  /**
   * When the real fix behind this snapshot was measured (its raw position, accuracy, speed and
   * course), in milliseconds since the Unix epoch; never when the snapshot was made. Absent when
   * dead-reckoned and without a fix. During an Android simulated drive it is the simulated fix's.
   */
  fixTimestampMs?: number;
  horizontalAccuracyMeters?: number;
  /**
   * A trip restored after a relaunch whose place on the route is not confirmed yet. The
   * snapshot then carries the trip and the raw position only: no guidance, step, progress,
   * matched position, road or speed limit. Guidance resumes with the first snapshot without it.
   */
  isAcquiringPosition?: boolean;
  /**
   * Why the trip under way has no maneuver to show, decided by the navigation core: a restored
   * trip finding its place (`locating`), one off its route with no guidance since it was saved, or
   * any trip off its route for five seconds or more of fix time (`rerouting` while a route is
   * fetched, otherwise `proceed-to-route`). Absent while there is a maneuver, and without a trip.
   * Nothing about the trip is derived from the route while present.
   */
  tripPause?: 'locating' | 'proceed-to-route' | 'rerouting';
  /** The matched position is extrapolated along the route through a short gap in fixes. */
  isDeadReckoning?: boolean;
  isOffRoute: boolean;
  matchedCoordinate?: NativeNavigationCoordinate;
  matchedCourseDegrees?: number;
  phase: 'arrived' | 'idle' | 'tracking';
  rawCoordinate?: NativeNavigationCoordinate;
  /**
   * The latest real fix's GPS course, in [0, 360), when it proves the direction of travel (a valid
   * course at 2 m/s or more). Absent when dead-reckoned, once arrived, and without a fix. Off the
   * route, where there is no `matchedCourseDegrees`, it is the vehicle's course.
   */
  rawCourseDegrees?: number;
  rerouteCount: number;
  /**
   * The driver kept the selected route when last offered a replacement in Ask first, and nothing
   * has been offered since: off the route they are to drive back to it. Absent otherwise.
   */
  rerouteDeclined?: true;
  rerouteMode?: NativeRerouteMode;
  rerouteProposal?: NativeRerouteProposal;
  guidance?: NativeCarPlayGuidance;
  stillTherePrompt?: NativeStillTherePrompt;
  routeProgress: number;
  routeStatus: 'reroute-failed' | 'rerouting' | 'tracking';
  routeVersion: number;
  safetyCameraAlert?: NativeSafetyCameraAlert;
  sequence: number;
  /**
   * Android only: this snapshot belongs to a trip started by Simulate drive, from its start through
   * its arrival until End, Done or a live route replaces it. The core writes it when it makes the
   * snapshot, so it holds however late the snapshot arrives; the trip's position and fix are not
   * where the phone is. Absent otherwise, and never sent by iOS.
   */
  simulated?: true;
  /** Posted limit at the matched position from route annotations; absent when unknown. */
  speedLimitKph?: number;
  speedMetersPerSecond?: number;
  speedingState?: NativeSpeedingState;
  stateVersion: number;
  trip?: NativeCarPlayTrip;
  /**
   * Why the last trip ended without the driver ending it; present only while no trip is active.
   * Each is a trip saved before the app was closed that was not restored. A restored trip off its
   * route is rerouted, not ended.
   */
  tripEndReason?: NativeTripEndReason;
}

/**
 * - `restored-trip-expired`: it was saved 12 hours ago or more.
 * - `restored-trip-too-far`: the first accurate position was further from its route than any drive
 *   since it was saved could have taken the car.
 * - `restored-trip-arrived`: the first accurate position was off the route beside its destination.
 * - `restored-trip-unavailable`: the saved trip could not be read or started again.
 */
export type NativeTripEndReason =
  | 'restored-trip-arrived'
  | 'restored-trip-expired'
  | 'restored-trip-too-far'
  | 'restored-trip-unavailable';

export type NativeCarPlayGuidancePhase = 'arrived' | 'navigating' | 'preview';

export interface NativeCarPlayGuidance {
  distanceToManeuverMeters: number;
  durationToManeuverSeconds: number;
  instruction: string;
  maneuverType: string;
  phase: NativeCarPlayGuidancePhase;
  remainingDistanceMeters: number;
  remainingDurationSeconds: number;
  roadName: string;
  stepIndex: number;
}

/** One approach lane, left to right; mirrors the `/v2/routes` step `lanes` contract. */
export interface NativeRouteLane {
  active?: boolean;
  indications: string[];
  valid: boolean;
  validIndication?: string;
}

/**
 * A route step. Contract 10 carries the optional `/v2/routes` step metadata through native, so a
 * trip native rerouted or CarPlay started still has its lanes and signposts on the phone.
 * `spokenInstruction` describes this step's own maneuver (the v2 meaning).
 */
export interface NativeCarPlayRouteStep {
  bearingAfterDegrees?: number;
  bearingBeforeDegrees?: number;
  currentRoadName?: string;
  distanceMeters: number;
  durationSeconds: number;
  exitNumber?: string;
  geometry: NativeNavigationCoordinate[];
  instruction: string;
  junctionName?: string;
  lanes?: NativeRouteLane[];
  maneuverModifier?: string;
  maneuverType: string;
  roadName: string;
  roundaboutExit?: number;
  signpost?: string;
  signpostBranch?: string[];
  signpostToward?: string[];
  spokenInstruction?: string;
}

export interface NativeRoutePreferences {
  avoidFerries: boolean;
  avoidHighways: boolean;
  avoidTolls: boolean;
  avoidUnpaved: boolean;
}

export interface NativeCarPlayTrip {
  /** Per geometry segment, only on a route a live traffic source observed. */
  congestion?: ('free' | 'heavy' | 'slow' | 'stopped' | 'unknown')[];
  destination: NativeNavigationDestination;
  distanceMeters: number;
  durationSeconds: number;
  geometry: NativeNavigationCoordinate[];
  id: string;
  preferences: NativeRoutePreferences;
  source?: string;
  speedLimitsKph?: number[];
  steps: NativeCarPlayRouteStep[];
  traffic?: {
    delaySeconds: number;
    /** Sourced traffic only: oldest publication boundary of the traffic used (ISO 8601). */
    oldestObservedAt?: string;
    typicalDurationSeconds: number;
  };
  /**
   * Who measured `traffic`/`congestion` when it is not the routing provider: `navoss-community`
   * (opted-in NavOSS drivers) or `calgary-travel-times` (The City of Calgary's main-road travel
   * times). Kept with a restored trip; any other id is presented as no traffic.
   */
  trafficSource?: string;
  waypoints?: NativeNavigationDestination[];
}

export interface NativeCarPlayState {
  connected: boolean;
  guidance?: NativeCarPlayGuidance;
  hasActiveTrip: boolean;
}

export interface NativeNavigationPreferences {
  audioMode: NativeNavigationAudioMode;
  rerouteMode?: NativeRerouteMode;
  routePreferences: NativeRoutePreferences;
  speedingAudibleWarning?: boolean;
  /** km/h over the posted limit before `speedingState` turns `over-limit` (0-20, default 5). */
  speedingToleranceKph?: number;
}

export type NativeOfflineCatalog =
  'available' | 'loading' | 'not-published' | 'unreachable' | 'unsupported';

export type NativeOfflineRegionState =
  | 'downloading'
  | 'failed'
  | 'installed'
  | 'installing'
  | 'not-downloaded'
  | 'paused'
  | 'queued'
  | 'verifying';

export interface NativeOfflineFailure {
  availableBytes?: number;
  reason: 'installation' | 'integrity' | 'network' | 'server' | 'storage' | 'unsupported';
  requiredBytes?: number;
  statusCode?: number;
}

export interface NativeOfflineRegion {
  attribution: { license: string; text: string; url: string }[];
  /** `[west, south, east, north]`. */
  bounds: [number, number, number, number];
  /** Bytes still to download for this region, including shared resources not yet installed. */
  downloadBytes: number;
  failure?: NativeOfflineFailure;
  id: string;
  installedBytes?: number;
  installedDataDate?: string;
  installedVersion?: string;
  name: string;
  receivedBytes?: number;
  state: NativeOfflineRegionState;
  totalBytes?: number;
  updateAvailable: boolean;
}

export interface NativeOfflineState {
  availableBytes?: number;
  bundleVersion?: string;
  catalog: NativeOfflineCatalog;
  dataDate?: string;
  networkAvailable: boolean;
  preferOffline: boolean;
  regions: NativeOfflineRegion[];
  /** The manifest came from the device cache after a failed refresh. */
  stale: boolean;
  storageBytes: number;
}

export interface NativeOfflineRouteRequest {
  alternatives: number;
  destination: NativeNavigationDestination;
  origin: NativeNavigationCoordinate;
  originHeadingDegrees?: number;
  originHorizontalAccuracyMeters?: number;
  preferences: NativeRoutePreferences;
  waypoints: NativeNavigationDestination[];
}

export type NativeOfflineErrorCode =
  'engine-unavailable' | 'no-route' | 'not-installed' | 'outside-coverage';

export type NativeOfflineRouteResult =
  { ok: true; trips: NativeCarPlayTrip[] } | { code: NativeOfflineErrorCode; ok: false };

export interface NativeOfflinePlace {
  address?: string;
  category: 'address' | 'landmark' | 'neighborhood' | 'poi';
  detailCategory?: string;
  /** Straight-line ranking distance, not a driving distance. */
  distanceMeters: number;
  id: string;
  label: string;
  latitude: number;
  longitude: number;
  name: string;
  nameSource: 'address' | 'category' | 'osm';
}

export type NativeOfflineSearchResult =
  | { bundleVersion: string; ok: true; osmTimestamp: string; results: NativeOfflinePlace[] }
  | { code: NativeOfflineErrorCode; ok: false };

/**
 * A snapshot as the module hands it over. Android passes the shared core's JSON text untouched
 * (`snapshotJson`, about 48 KB with the trip) and JavaScript parses it once; converting it field
 * by field across the bridge costs far more. Read it through `native-navigation.ts`.
 */
export type NativeSnapshotPayload = NativeNavigationSnapshot | { snapshotJson: string };

type NavOSSNavigationEvents = {
  onCarPlayNavigationEnded(event: { reason: 'carplay' }): void;
  onCarPlayStateChanged(state: NativeCarPlayState): void;
  onCommunityStateChanged(state: NativeCommunityState): void;
  onNavigationPreferencesChanged(preferences: NativeNavigationPreferences): void;
  onNavigationSnapshot(snapshot: NativeSnapshotPayload): void;
  onOfflineStateChanged(state: NativeOfflineState): void;
  /** Android only: a simulated drive started or ended. */
  onSimulatedDriveChanged(event: { active: boolean }): void;
  /** Android only: speech or trip storage changed (`getHostStatus`). */
  onHostStatusChanged(status: NativeHostStatus): void;
  /** Android only: system location availability changed (e.g. Quick Settings toggle while foregrounded). */
  onLocationAvailabilityChanged(event: { availability: NativeLocationAvailability }): void;
  /** Android only: idle position fix from the platform LocationManager (AOSP fallback without GMS). */
  onIdleLocation(fix: NativeIdleLocationFix): void;
};

/** Android only: what the native host knows that the snapshot does not say. */
export interface NativeHostStatus {
  /** `false` when text-to-speech failed to start or has no usable voice: prompts are not spoken. */
  speechAvailable: boolean;
  /** `false` while the active trip is not saved on the device: it would not survive the app closing. */
  tripSaved: boolean;
}

/**
 * Android only: whether this device can follow a moving car. `no-gps`: no GPS receiver (Wi-Fi
 * positions cannot); `location-off`: turned off in settings; `permission-denied`: precise
 * location not granted.
 */
export type NativeLocationAvailability =
  'available' | 'location-off' | 'no-gps' | 'permission-denied';

/** Android only: a position fix from the platform `LocationManager` (no Google Play services). */
export interface NativeIdleLocationFix {
  accuracy: number | null;
  heading: number | null;
  latitude: number;
  longitude: number;
  /**
   * Delivered by a mock-location app (`Location.isMock`, `isFromMockProvider` before Android 12),
   * as `expo-location` reports it: never drawn as the vehicle.
   */
  mocked: boolean;
  speed: number | null;
  timestamp: number;
}

declare class NavOSSNavigationModule extends NativeModule<NavOSSNavigationEvents> {
  acceptRerouteProposal(id: string): boolean;
  clearCarPlayTrip(): void;
  clearDestinationHistory(): void;
  clearRecentDestinations(): void;
  clearRoute(): NativeSnapshotPayload;
  deleteOfflineRegion(regionId: string): 'blocked-by-active-route' | 'deleted';
  downloadOfflineRegion(regionId: string): void;
  declineRerouteProposal(id: string): boolean;
  dismissStillThere(reportId: string): void;
  fetchCommunityReports(
    bounds: NativeCommunityBounds,
  ): Promise<NativeCommunityResult<{ reports: NativeCommunityReport[] }>>;
  getCarPlayState(): NativeCarPlayState;
  getAudioMode(): NativeNavigationAudioMode;
  getCapabilities(): NativeNavigationCapabilities;
  getCommunityState(): Promise<NativeCommunityState>;
  getDestinationCatalog(): NativeDestinationCatalog;
  getGooglePlacesOpenSourceLicenseInfo(): string | null;
  getNavigationPreferences(): NativeNavigationPreferences;
  getOfflineMapStyle(
    slug: string,
    latitude: number | null,
    longitude: number | null,
  ): { style: string; use: boolean } | null;
  getOfflineState(): NativeOfflineState;
  offlineRegionCovers(points: NativeNavigationCoordinate[]): boolean;
  getRecentDestinationIds(): string[];
  getRoutePreferences(): NativeRoutePreferences;
  /** Android only. */
  getHostStatus?(): NativeHostStatus;
  /** Android only. */
  getLocationAvailability?(): NativeLocationAvailability;
  /** Android only: whether Google Play services is usable for `expo-location` (false on AOSP / disabled GMS). */
  hasPlayServicesLocation?(): boolean;
  /** Android only: one-shot fix from platform LocationManager (AOSP fallback without GMS). */
  getCurrentLocation?(timeoutMs: number): Promise<NativeIdleLocationFix | null>;
  /** Android only: last known fix from platform LocationManager (AOSP fallback without GMS). */
  getLastKnownLocation?(
    maxAgeMs: number,
    requiredAccuracyMeters: number,
  ): Promise<NativeIdleLocationFix | null>;
  /** Android only: starts idle LocationManager updates emitted via `onIdleLocation`. */
  startIdleLocationWatch?(): boolean;
  /** Android only: stops idle LocationManager updates. */
  stopIdleLocationWatch?(): void;
  getSnapshot(): NativeSnapshotPayload;
  isFavoriteDestination(id: string): boolean;
  isCarPlayVisualHarness(): boolean;
  isGooglePlaceRatingAvailable(): boolean;
  /** Android only: a simulated drive is feeding the trip instead of real fixes. */
  isSimulatingDrive?(): boolean;
  /** Android only: the current trip, or the arrival it ended in, came from a simulated drive. */
  isSimulatedTrip?(): boolean;
  pauseOfflineRegion(regionId: string): void;
  planOfflineRoutes(request: NativeOfflineRouteRequest): Promise<NativeOfflineRouteResult>;
  recordRecentDestination(destination: NativeNavigationDestination): void;
  refreshOfflineManifest(): Promise<NativeOfflineState>;
  replaceFavoriteDestinations(destinations: NativeNavigationDestination[]): void;
  resetCommunityIdentity(): Promise<NativeCommunityResult>;
  searchOffline(
    query: string,
    latitude: number | null,
    longitude: number | null,
    limit: number,
    category: string | null,
  ): Promise<NativeOfflineSearchResult>;
  setHomeDestination(destination: NativeNavigationDestination | null): void;
  setAnnounceRoadReports(enabled: boolean): void;
  setAudioMode(mode: NativeNavigationAudioMode): void;
  setPreferOfflineMaps(prefer: boolean): void;
  setRerouteMode(mode: NativeRerouteMode): void;
  setRoute(trip: NativeCarPlayTrip): NativeSnapshotPayload;
  setRoutePreferences(preferences: NativeRoutePreferences): void;
  setShareRoadReports(enabled: boolean): void;
  setShareTrafficSpeeds(enabled: boolean): void;
  setSpeedingWarning(toleranceKph: number, audible: boolean): void;
  setWorkDestination(destination: NativeNavigationDestination | null): void;
  /**
   * Android only: starts `trip` driven along its own geometry at each step's average speed
   * instead of by real fixes, until it arrives or is cleared. Nothing is uploaded for it.
   */
  startSimulatedDrive?(trip: NativeCarPlayTrip): NativeSnapshotPayload;
  stopAnnouncements(): void;
  submitCommunityReport(
    report: NativeCommunityReportSubmission,
  ): Promise<NativeCommunityResult<{ expiresAtMs: number; merged: boolean; reportId: string }>>;
  toggleFavoriteDestination(destination: NativeNavigationDestination): boolean;
  updateLocation(location: NativeNavigationLocationSample): NativeSnapshotPayload;
  voteCommunityReport(
    reportId: string,
    vote: 'not-present' | 'present',
    observedAt?: NativeVoteObservation,
  ): Promise<NativeCommunityResult<{ active: boolean }>>;
  withdrawCommunityReport(reportId: string): Promise<NativeCommunityResult>;
}

export default requireNativeModule<NavOSSNavigationModule>('NavOSSNavigation');
