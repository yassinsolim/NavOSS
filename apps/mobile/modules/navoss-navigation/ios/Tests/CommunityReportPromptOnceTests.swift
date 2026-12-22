import Foundation
import XCTest

@testable import NavOSSNavigationCore

/// "Still there?" is asked at most once about a report, even when the prompt goes away unanswered.
final class CommunityReportPromptOnceTests: XCTestCase {
  private let latitude = 51.0447

  private func coordinate(_ meters: Double) -> NavOSSCarPlayCoordinate {
    NavOSSCarPlayCoordinate(
      latitude: latitude,
      longitude: -114.2 + meters / (navigationMetersPerDegreeLatitude * cos(latitude * .pi / 180)))
  }

  private var geometry: [NavOSSCarPlayCoordinate] {
    stride(from: 0.0, through: 5_000.0, by: 250).map { coordinate($0) }
  }

  /// A monitor that has just asked about report "r", 100 m behind the driver.
  private func askedMonitor() -> NavigationCommunityReportMonitor {
    let now = Date(timeIntervalSince1970: 1_794_506_640)
    var monitor = NavigationCommunityReportMonitor()
    monitor.setReports([
      NavOSSCommunityReport(
        confirmations: 0,
        coordinate: coordinate(1_000),
        expiresAt: now.addingTimeInterval(3_600),
        id: "r",
        reportedAt: now.addingTimeInterval(-300),
        state: .unconfirmed,
        type: .pothole)
    ])
    monitor.startTrip(geometry: geometry, maneuverAlongMeters: [])
    _ = monitor.update(alongMeters: 1_050, isTracking: true, now: 0)
    _ = monitor.update(alongMeters: 1_100, isTracking: true, now: 10)
    XCTAssertEqual(monitor.stillTherePrompt?.reportId, "r")
    return monitor
  }

  func testLosingTheMatchedPositionDoesNotAskAgain() {
    var monitor = askedMonitor()
    _ = monitor.update(alongMeters: nil, isTracking: false, now: 11)
    XCTAssertNil(monitor.stillTherePrompt)
    _ = monitor.update(alongMeters: 1_200, isTracking: true, now: 1_000)
    XCTAssertNil(monitor.stillTherePrompt)
  }

  func testARerouteDoesNotAskAgain() {
    var monitor = askedMonitor()
    monitor.replaceRoute(geometry: geometry, maneuverAlongMeters: [])
    XCTAssertNil(monitor.stillTherePrompt)
    _ = monitor.update(alongMeters: 1_200, isTracking: true, now: 1_000)
    XCTAssertNil(monitor.stillTherePrompt)
  }
}
