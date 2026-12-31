import XCTest

@testable import NavOSSNavigationCore

/// When a departure stops showing the route it left (`NavigationSnapshot.withdrawsRouteGuidance`):
/// after `navigationOffRouteGuidanceSeconds` of fix time from the fix that put the vehicle off the
/// route, measured by the fixes' own capture times; never for untimed input or on the route.
final class NavigationOffRouteGuidanceTests: XCTestCase {
  private func departure(
    fixTimestamp: TimeInterval?,
    offRouteSince: TimeInterval?,
    isOffRoute: Bool = true,
    phase: NavigationPhase = .tracking
  ) -> NavigationSnapshot {
    NavigationSnapshot(
      distanceFromRouteMeters: 80,
      horizontalAccuracyMeters: 5,
      isOffRoute: isOffRoute,
      matchedCoordinate: nil,
      matchedCourseDegrees: nil,
      phase: phase,
      rawCoordinate: nil,
      routeProgress: 0.4,
      routeVersion: 1,
      sequence: 1,
      speedMetersPerSecond: 12,
      fixTimestamp: fixTimestamp,
      offRouteSince: offRouteSince
    )
  }

  func testTheRouteKeepsGuidingForFiveSecondsOfFixTimeAfterADeparture() {
    XCTAssertFalse(departure(fixTimestamp: 1_000, offRouteSince: 1_000).withdrawsRouteGuidance)
    XCTAssertFalse(departure(fixTimestamp: 1_004.9, offRouteSince: 1_000).withdrawsRouteGuidance)
    XCTAssertTrue(departure(fixTimestamp: 1_005, offRouteSince: 1_000).withdrawsRouteGuidance)
    XCTAssertTrue(departure(fixTimestamp: 1_060, offRouteSince: 1_000).withdrawsRouteGuidance)
  }

  func testNoFixTimeOrNoDepartureNeverWithdrawsTheRoute() {
    // Untimed input (replay) and a dead-reckoned update carry no capture time to measure by.
    XCTAssertFalse(departure(fixTimestamp: nil, offRouteSince: 1_000).withdrawsRouteGuidance)
    XCTAssertFalse(departure(fixTimestamp: 1_060, offRouteSince: nil).withdrawsRouteGuidance)
    // Back on the route (rejoined, or a replacement installed): guided again at once.
    XCTAssertFalse(
      departure(fixTimestamp: 1_060, offRouteSince: 1_000, isOffRoute: false)
        .withdrawsRouteGuidance)
    XCTAssertFalse(
      departure(fixTimestamp: 1_060, offRouteSince: 1_000, phase: .arrived).withdrawsRouteGuidance)
  }
}
