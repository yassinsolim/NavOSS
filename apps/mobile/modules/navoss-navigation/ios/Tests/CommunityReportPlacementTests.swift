import Foundation
import XCTest

@testable import NavOSSNavigationCore

final class CommunityReportPlacementTests: XCTestCase {
  private let latitude = 51.0447

  private func coordinate(_ meters: Double) -> NavOSSCarPlayCoordinate {
    NavOSSCarPlayCoordinate(
      latitude: latitude,
      longitude: -114.2 + meters / (navigationMetersPerDegreeLatitude * cos(latitude * .pi / 180)))
  }

  func testReportOnADenselySampledRouteIsPlacedWhereItIs() {
    let now = Date(timeIntervalSince1970: 1_794_506_640)
    var monitor = NavigationCommunityReportMonitor()
    monitor.setReports([
      NavOSSCommunityReport(
        confirmations: 0,
        coordinate: coordinate(1_000),
        expiresAt: now.addingTimeInterval(3_600),
        id: "a",
        reportedAt: now.addingTimeInterval(-300),
        state: .unconfirmed,
        type: .pothole)
    ])
    monitor.startTrip(
      geometry: stride(from: 0.0, through: 2_000.0, by: 10.0).map { coordinate($0) },
      maneuverAlongMeters: [])

    let alert = monitor.update(alongMeters: 500, isTracking: true, now: 0)
    XCTAssertEqual(alert?.distanceAheadMeters ?? 0, 500, accuracy: 5)

    _ = monitor.update(alongMeters: 970, isTracking: true, now: 10)
    XCTAssertNotNil(monitor.activeAlert)

    _ = monitor.update(alongMeters: 1_015, isTracking: true, now: 20)
    XCTAssertNil(monitor.activeAlert)
    XCTAssertNil(monitor.stillTherePrompt)
  }
}
