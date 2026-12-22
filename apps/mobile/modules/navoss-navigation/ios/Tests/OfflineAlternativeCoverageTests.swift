import XCTest

@testable import NavOSSNavigationCore

/// Graph tiles reach past a region's polygon, so an alternate can leave coverage while the main
/// route stays inside. Losing that alternate must not cost the driver the main route.
final class OfflineAlternativeCoverageTests: XCTestCase {
  private func calgaryTrips() throws -> (region: NavOSSOfflineRegion, trips: [NavOSSCarPlayTrip]) {
    let manifest = try NavOSSOfflineManifest.parse(OfflineFixtures.data("manifest-2026-11-11.json"))
    let trips = try navOSSOfflineTrips(
      fromValhallaJSON: OfflineFixtures.data("calgary-downtown-north.response.json"),
      destination: NavOSSCarPlayDestination(
        id: "dest", label: "Destination", latitude: 51.0866, longitude: -114.1305,
        name: "Destination"),
      waypoints: [],
      preferences: NavOSSRoutePreferences()
    )
    return (try XCTUnwrap(manifest.region(id: "calgary")), trips)
  }

  /// The same trip with a point near Edmonton, outside the Calgary region.
  private func leavingCoverage(_ trip: NavOSSCarPlayTrip) -> NavOSSCarPlayTrip {
    NavOSSCarPlayTrip(
      destination: trip.destination, distanceMeters: trip.distanceMeters,
      durationSeconds: trip.durationSeconds,
      geometry: trip.geometry + [NavOSSCarPlayCoordinate(latitude: 53.5, longitude: -113.5)],
      id: trip.id, steps: trip.steps)
  }

  func testAnAlternateLeavingCoverageKeepsTheOtherRoutes() throws {
    let (region, trips) = try calgaryTrips()
    XCTAssertEqual(trips.count, 3)
    let mixed = [trips[0], leavingCoverage(trips[1]), trips[2]]
    XCTAssertEqual(
      navOSSOfflineTripsInside(mixed, region: region).map(\.id), [trips[0].id, trips[2].id])
  }

  func testNoRouteRemainsWhenEveryRouteLeavesCoverage() throws {
    let (region, trips) = try calgaryTrips()
    XCTAssertTrue(
      navOSSOfflineTripsInside(trips.map(leavingCoverage), region: region).isEmpty)
  }
}
