import XCTest

@testable import NavOSSNavigationCore

private typealias Trace = NavigationTrace

/// Where arrival may count and how far prediction may run near the end of a route, and which pass
/// of an out-and-back a trip that starts off the road is placed on.
final class NavigationArrivalAndPredictionTests: XCTestCase {
  /// Drives `corners` at one fix per second and returns every snapshot.
  private func drive(
    _ core: NavigationCore, _ corners: [(Double, Double)], speed: Double, from start: Double
  ) throws -> [NavigationSnapshot] {
    try Trace.positions(along: corners, every: speed).enumerated().map { index, position in
      try core.updateLocation(
        Trace.sample(
          x: position.x, y: position.y, courseDegrees: position.courseDegrees, speed: speed,
          time: start + Double(index)))
    }
  }

  /// Start tapped in a car park beside an errand to a shop and back on the same street. The first
  /// fix is off the road and rolling the way the return leg runs, which must not place the trip at
  /// the end of the route: it used to be announced as arrived (or off route) while leaving.
  func testAnOutAndBackStartedOffTheRoadBeginsOnTheOutboundLeg() throws {
    for startX in [3.0, 20, 60] {
      for speed in [3.0, 5, 10] {
        let context = "start \(startX) m along, \(speed) m/s"
        let core = NavigationCore()
        try core.setRoute(Trace.route([(0, 0), (3_000, 0), (0, 0)]))
        try core.updateLocation(
          Trace.sample(x: startX, y: 60, courseDegrees: 270, speed: 1.5, time: 0))
        let snapshots = try drive(
          core, [(startX, 60), (startX, 0), (900, 0)], speed: speed, from: 1)
        for snapshot in snapshots {
          XCTAssertNotEqual(snapshot.phase, .arrived, context)
          XCTAssertFalse(snapshot.isOffRoute, context)
        }
        let last = try XCTUnwrap(snapshots.last)
        XCTAssertEqual(last.routeProgress * 6_000, 900, accuracy: 15, context)
      }
    }
  }

  /// Parked within the arrival distance of the end of a short route. 98% of 300 m is 6 m from the
  /// end, so the trip used to stay active until the driver ended it.
  func testAShortRouteArrivesWhenParkedJustShortOfItsEnd() throws {
    for length in [200.0, 300, 600, 1_000] {
      let core = NavigationCore()
      try core.setRoute(Trace.route([(0, 0), (length, 0)]))
      _ = try drive(core, [(0, 0), (length - 15, 0)], speed: 10, from: 0)
      var snapshot = core.currentSnapshot()
      for second in 0..<5 where snapshot.phase != .arrived {
        snapshot = try core.updateLocation(
          Trace.sample(x: length - 15, y: 0, speed: 0, time: 200 + Double(second)))
      }
      XCTAssertEqual(snapshot.phase, .arrived, "\(length) m")
    }
  }

  func testAShortRouteDoesNotArriveBeyondTheArrivalDistance() throws {
    let core = NavigationCore()
    try core.setRoute(Trace.route([(0, 0), (300, 0)]))
    _ = try drive(core, [(0, 0), (255, 0)], speed: 10, from: 0)
    for second in 0..<10 {
      let snapshot = try core.updateLocation(
        Trace.sample(x: 255, y: 0, speed: 0, time: 200 + Double(second)))
      XCTAssertNotEqual(snapshot.phase, .arrived)
    }
  }

  /// The last 2% of a 10 km route is 200 m of ordinary driving: a gap in fixes there is bridged
  /// like anywhere else, but never into the arrival distance.
  func testDeadReckoningContinuesThroughTheLastTwoPercentOfALongRoute() throws {
    let core = NavigationCore()
    try core.setRoute(Trace.route([(0, 0), (10_000, 0)]))
    for second in 0...3 {
      try core.updateLocation(
        Trace.sample(
          x: 9_790 + Double(second) * 20, y: 0, courseDegrees: 90, speed: 20,
          time: Double(second)))
    }
    let bridged = try XCTUnwrap(core.deadReckon(at: Trace.time(6)))
    XCTAssertEqual(bridged.routeProgress * 10_000, 9_910, accuracy: 2)
    let capped = try XCTUnwrap(core.deadReckon(at: Trace.time(15)))
    XCTAssertEqual(capped.routeProgress * 10_000, 9_970, accuracy: 2)
    XCTAssertEqual(capped.phase, .tracking)
  }

  func testCarPlayMayRunOnThroughTheLastTwoPercentOfALongRoute() throws {
    func geometry(_ corners: [(Double, Double)]) -> [NavOSSCarPlayCoordinate] {
      Trace.route(corners).map {
        NavOSSCarPlayCoordinate(latitude: $0.latitude, longitude: $0.longitude)
      }
    }
    let end = Trace.coordinate(10_000, 0)
    let session = NavigationSession()
    try session.start(
      NavOSSCarPlayTrip(
        destination: NavOSSCarPlayDestination(
          id: "destination", label: "Destination", latitude: end.latitude,
          longitude: end.longitude, name: "Destination"),
        distanceMeters: 10_000, durationSeconds: 500, geometry: geometry([(0, 0), (10_000, 0)]),
        id: "trip",
        steps: [
          NavOSSCarPlayRouteStep(
            distanceMeters: 10_000, durationSeconds: 500, geometry: geometry([(0, 0), (10_000, 0)]),
            instruction: "Head east", maneuverType: "depart", roadName: "1 Ave")
        ]))
    var update: NavigationSessionUpdate?
    for second in 0...3 {
      update = try session.updateLocation(
        Trace.sample(
          x: 9_790 + Double(second) * 20, y: 0, courseDegrees: 90, speed: 20,
          time: Double(second)))
    }
    let runOn = try XCTUnwrap(update?.carPlayRunOn)
    XCTAssertEqual((runOn.limitProgress ?? 0) * 10_000, 9_970, accuracy: 2)
  }
}
