import Foundation

public enum NavOSSNavigationRouteStatus: String, Sendable {
  case rerouteFailed = "reroute-failed"
  case rerouting
  case tracking
}

/// A trip the core ended on its own, which the phone tells the driver about. Each is a trip
/// restored after a relaunch (see `NavigationEngine.resumePersistedNavigation`); being off the
/// route is not one of them: a restored trip off its route is rerouted like any other.
public enum NavOSSTripEndReason: String, Sendable {
  /// The saved trip was 12 hours old or more (`NavOSSActiveTripStore`'s expiry).
  case restoredTripExpired = "restored-trip-expired"
  /// The first accurate fix was further from all of the route than any vehicle could have
  /// driven since the saved position (`navOSSRestoredTripEnding`).
  case restoredTripTooFar = "restored-trip-too-far"
  /// The first accurate fix was off the route beside its destination: the trip had got there.
  case restoredTripArrived = "restored-trip-arrived"
  /// The saved trip could not be read, or could not be started again.
  case restoredTripUnavailable = "restored-trip-unavailable"
}

/// What the navigation service tells the phone and CarPlay, on every read and every change.
struct NavOSSNavigationServiceState: Sendable {
  let guidance: NavOSSCarPlayGuidance?
  /// A trip restored after a relaunch whose position on the route is not confirmed yet. It is
  /// shown as finding its place, with End; see `acquiringRestoredTrip()`.
  var isAcquiringPosition = false
  let navigation: NavigationSnapshot
  let rerouteCount: Int
  /// The driver kept the selected route when last offered a replacement in Ask first, and
  /// nothing has been offered since (`NavigationRerouteConsent.holdsDecline`): off the route they
  /// are to drive back to it.
  var rerouteDeclined = false
  let rerouteMode: NavOSSRerouteMode
  let rerouteProposal: NavigationRerouteProposal?
  let roadContext: NavigationRoadContext
  let routeStatus: NavOSSNavigationRouteStatus
  let safetyCameraAlert: NavigationSafetyCameraAlert?
  /// The trip was started as a simulated drive (Android's Simulate drive), not driven by the
  /// vehicle's own fixes: its positions are not where the phone is. Read with the trip, so it
  /// holds for every state of that trip through arrival, until it is cleared or another trip
  /// starts. Never set on iOS.
  var simulated = false
  let speedingState: NavOSSSpeedingState
  let stateVersion: UInt64
  let trip: NavOSSCarPlayTrip?
  /// Why the last trip ended without the driver ending it; `nil` while a trip is active.
  let tripEndReason: NavOSSTripEndReason?
  /// Why the trip under way has no maneuver to show (`NavigationEngine.tripPauseLocked`); `nil`
  /// with a maneuver, or without a trip. Every surface reads "a trip with a maneuver", "a trip
  /// paused" and "no trip" from `trip` and this, never from missing guidance.
  var tripPause: NavOSSCarPlayTripPause? = nil

  /// The state of a restored trip before a fix is matched on a known pass: the trip and the
  /// latest raw position, course and capture time, and nothing taken from where the trip was
  /// saved or from a fix that is not matched yet. No maneuver, step, progress, matched position,
  /// road, speed limit, speeding or camera alert, so no surface can show or announce the saved
  /// step as current.
  func acquiringRestoredTrip() -> NavOSSNavigationServiceState {
    NavOSSNavigationServiceState(
      guidance: nil,
      isAcquiringPosition: true,
      navigation: NavigationSnapshot(
        distanceFromRouteMeters: nil,
        horizontalAccuracyMeters: navigation.horizontalAccuracyMeters,
        isOffRoute: false,
        matchedCoordinate: nil,
        matchedCourseDegrees: nil,
        phase: .tracking,
        rawCoordinate: navigation.rawCoordinate,
        routeProgress: 0,
        routeVersion: navigation.routeVersion,
        sequence: navigation.sequence,
        speedMetersPerSecond: navigation.speedMetersPerSecond,
        rawCourseDegrees: navigation.rawCourseDegrees,
        isPassConfirmed: false,
        fixTimestamp: navigation.fixTimestamp
      ),
      rerouteCount: rerouteCount,
      rerouteMode: rerouteMode,
      rerouteProposal: nil,
      roadContext: .unknown,
      routeStatus: .tracking,
      safetyCameraAlert: nil,
      speedingState: .unknown,
      stateVersion: stateVersion,
      trip: trip,
      tripEndReason: nil,
      tripPause: .locating
    )
  }
}
