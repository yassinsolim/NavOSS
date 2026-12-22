import Foundation
import XCTest

@testable import NavOSSNavigationCore

/// A route with a stop has an arrival at the end of every leg, and the provider words each one
/// "You have arrived at your destination." Only the last one is the destination.
final class NavigationStopSpeechTests: XCTestCase {
  func testAStopIsNotAnnouncedAsTheDestination() throws {
    let trip = try XCTUnwrap(
      try NavigationRoutesV2Tests.trips("calgary-deerfoot-glenmore-break.v2", version: .v2).first)
    let arrivals = trip.steps.indices.filter { trip.steps[$0].maneuverType == "arrive" }
    XCTAssertEqual(arrivals.count, 2, "one stop and the destination")
    let stop = try XCTUnwrap(arrivals.first)
    let destination = try XCTUnwrap(arrivals.last)

    let toStop = try announcements(trip, approaching: stop)
    XCTAssertEqual(toStop.count, 2)
    for prompt in toStop {
      XCTAssertTrue(prompt.localizedCaseInsensitiveContains("your stop is ahead, then "), prompt)
      XCTAssertFalse(prompt.localizedCaseInsensitiveContains("destination"), prompt)
    }
    XCTAssertEqual(
      try announcements(trip, approaching: destination),
      ["In 400 metres, your destination is ahead.", "Your destination is ahead."])
  }

  func testAStopKeepsItsSideOfTheRoad() throws {
    let trip = NavOSSCarPlayTrip(
      destination: NavOSSCarPlayDestination(
        id: "end", label: "", latitude: 51.04, longitude: -114.04, name: "End"),
      distanceMeters: 2_000,
      durationSeconds: 200,
      geometry: [
        NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.08),
        NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.04),
      ],
      id: "stop-side",
      steps: [
        step("Drive east.", type: "depart", distance: 1_000),
        step("Your destination is on the right.", type: "arrive", distance: 0),
        step("Drive east.", type: "depart", distance: 1_000),
        step("Your destination is on the left.", type: "arrive", distance: 0),
      ])

    XCTAssertEqual(
      try announcements(trip, approaching: 1),
      [
        "In 400 metres, your stop is on the right, then drive east.",
        "Your stop is on the right, then drive east.",
      ])
    XCTAssertEqual(
      try announcements(trip, approaching: 3),
      ["In 400 metres, your destination is on the left.", "Your destination is on the left."])
  }

  /// What is said 400 m and then 40 m before step `index`, in city traffic.
  private func announcements(_ trip: NavOSSCarPlayTrip, approaching index: Int) throws -> [String] {
    let planner = NavigationSpeechPlanner()
    return try [(400.0, 0.0), (40.0, 30.0)].map { distance, time in
      let guidance = NavOSSCarPlayGuidance(
        distanceToManeuverMeters: distance, durationToManeuverSeconds: distance / 12,
        instruction: "unused", maneuverType: "arrive", phase: .navigating,
        remainingDistanceMeters: distance, remainingDurationSeconds: distance / 12,
        roadName: "unused", stepIndex: index - 1)
      return try XCTUnwrap(
        planner.prompt(
          trip: trip, guidance: guidance, hasCurrentLocation: true, speedMetersPerSecond: 12,
          now: time)
      ).text
    }
  }

  private func step(_ instruction: String, type: String, distance: Double) -> NavOSSCarPlayRouteStep {
    NavOSSCarPlayRouteStep(
      distanceMeters: distance, durationSeconds: distance / 10, geometry: [],
      instruction: instruction, maneuverType: type, roadName: "")
  }
}
