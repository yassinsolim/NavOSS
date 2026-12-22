import Foundation
import XCTest

@testable import NavOSSNavigationCore

final class NavigationCoreTests: XCTestCase {
  /// Accepting a location while no trip runs must not touch the CarPlay store.
  ///
  /// The main scene rebuilds itself from `navOSSCarPlayStateDidChange`, and its no-trip branch is a
  /// full teardown: it cancels the in-flight route task, empties the route choices, releases the
  /// planning lease, and hides trip previews. Publishing a per-fix idle position through that state
  /// posted the notification about once a second, which cancelled route planning before the driver
  /// could pick a route. Idle position belongs to the map layer, not to shared trip state.
  func testIdlePositionDoesNotDisturbSharedCarPlayState() {
    let center = NotificationCenter()
    let store = NavOSSCarPlayTripStore(notificationCenter: center)
    store.setConnected(true)

    var posts = 0
    let observer = center.addObserver(
      forName: .navOSSCarPlayStateDidChange,
      object: store,
      queue: nil
    ) { _ in posts += 1 }
    defer { center.removeObserver(observer) }

    // Re-publishing the same idle-state connection must stay silent; only real transitions post.
    store.setConnected(true)

    XCTAssertEqual(posts, 0)
  }

  /// A Dashboard-only connection must count. Plugging in and never opening NavOSS on the head-unit
  /// screen connects the Dashboard scene alone; when only the template scene reported connection,
  /// nothing tracked and the idle map froze on exactly that path.
  func testDashboardAloneCountsAsConnected() {
    var scenes = NavOSSCarPlayConnectedScenes()
    XCTAssertFalse(scenes.isConnected)

    scenes.set(true, scene: "dashboard")

    XCTAssertTrue(scenes.isConnected)
  }

  /// Either scene disconnecting must not drop location while the other is still on screen.
  func testConnectionSurvivesUntilEverySceneDisconnects() {
    var scenes = NavOSSCarPlayConnectedScenes()
    scenes.set(true, scene: "template")
    scenes.set(true, scene: "dashboard")

    scenes.set(false, scene: "template")
    XCTAssertTrue(scenes.isConnected)

    scenes.set(false, scene: "dashboard")
    XCTAssertFalse(scenes.isConnected)
  }

  /// Disconnect arriving for a scene that never connected must not flip the state on.
  func testRepeatedDisconnectStaysDisconnected() {
    var scenes = NavOSSCarPlayConnectedScenes()
    scenes.set(false, scene: "dashboard")
    scenes.set(false, scene: "template")

    XCTAssertFalse(scenes.isConnected)
  }

  /// The reported freeze: with CarPlay connected but no trip started, tracking used to stop, so the
  /// map sat still until the phone was woken by hand. A connected display must keep location alive
  /// on its own.
  func testLocationTracksWhileCarPlayIsConnectedWithoutATrip() {
    XCTAssertTrue(
      navOSSShouldTrackLocation(
        hasActiveNavigation: false,
        isCarPlayRoutePlanning: false,
        isCarPlayConnected: true
      )
    )
  }

  func testLocationStopsOnceCarPlayDisconnectsWithNoOtherReason() {
    XCTAssertFalse(
      navOSSShouldTrackLocation(
        hasActiveNavigation: false,
        isCarPlayRoutePlanning: false,
        isCarPlayConnected: false
      ),
      "an idle phone with no display attached must not keep the location manager running"
    )
  }

  /// Under When In Use authorization this session is what survives the screen sleeping. Without it
  /// the CarPlay map freezes exactly as reported.
  func testBackgroundSessionHeldWhileCarPlayIsConnected() {
    XCTAssertTrue(
      navOSSShouldHoldBackgroundLocationSession(
        hasActiveNavigation: false,
        isCarPlayConnected: true
      )
    )
  }

  func testBackgroundSessionHeldDuringActiveNavigation() {
    XCTAssertTrue(
      navOSSShouldHoldBackgroundLocationSession(
        hasActiveNavigation: true,
        isCarPlayConnected: false
      )
    )
  }

  /// Idle phone use is deliberately excluded: the map is not visible, so a session would only cost
  /// battery and show the background indicator for nothing.
  func testNoBackgroundSessionForIdlePhoneUse() {
    XCTAssertFalse(
      navOSSShouldHoldBackgroundLocationSession(
        hasActiveNavigation: false,
        isCarPlayConnected: false
      )
    )
  }

  func testIdleCarPlayCameraFollowsEachFreshMapLibreFixWhileEnabled() {
    XCTAssertTrue(
      navOSSShouldFollowIdleCarPlayLocation(
        hasActiveGuidance: false,
        idleFollowEnabled: true,
        requestsUserLocation: true
      )
    )
    XCTAssertTrue(
      navOSSShouldFollowIdleCarPlayLocation(
        hasActiveGuidance: false,
        idleFollowEnabled: true,
        requestsUserLocation: true
      )
    )
  }

  func testIdleCarPlayCameraHoldsAfterPanOrRoutePreviewUntilRecenter() {
    XCTAssertFalse(
      navOSSShouldFollowIdleCarPlayLocation(
        hasActiveGuidance: false,
        idleFollowEnabled: false,
        requestsUserLocation: true
      )
    )
    XCTAssertTrue(
      navOSSShouldFollowIdleCarPlayLocation(
        hasActiveGuidance: false,
        idleFollowEnabled: true,
        requestsUserLocation: true
      )
    )
  }

  func testIdleCarPlayCameraDoesNotFollowDuringGuidanceOrWithoutLocation() {
    XCTAssertFalse(
      navOSSShouldFollowIdleCarPlayLocation(
        hasActiveGuidance: true,
        idleFollowEnabled: true,
        requestsUserLocation: true
      )
    )
    XCTAssertFalse(
      navOSSShouldFollowIdleCarPlayLocation(
        hasActiveGuidance: false,
        idleFollowEnabled: true,
        requestsUserLocation: false
      )
    )
  }

  func testLocationTrackingRequiresPlanningOrActiveNavigation() {
    XCTAssertFalse(
      navOSSShouldTrackLocation(
        hasActiveNavigation: false,
        isCarPlayRoutePlanning: false,
        isCarPlayConnected: false
      )
    )
    XCTAssertTrue(
      navOSSShouldTrackLocation(
        hasActiveNavigation: false,
        isCarPlayRoutePlanning: true,
        isCarPlayConnected: false
      )
    )
    XCTAssertTrue(
      navOSSShouldTrackLocation(
        hasActiveNavigation: true,
        isCarPlayRoutePlanning: false,
        isCarPlayConnected: false
      )
    )
  }

  func testLocationTrackingLeasesReleaseIndependently() {
    var leases = NavOSSLocationTrackingLeases()
    let first = leases.acquire()
    let second = leases.acquire()

    leases.release(first)
    XCTAssertTrue(leases.isActive)

    leases.release(second)
    XCTAssertFalse(leases.isActive)
  }

  func testCarPlayPublishUsesFreshFallbackBeforeFirstNavigationUpdate() {
    let fallback = NavOSSCarPlayPosition(
      coordinate: NavOSSCarPlayCoordinate(latitude: 51.0447, longitude: -114.0719),
      courseDegrees: 270,
      speedMetersPerSecond: 0,
      source: .fix(capturedAt: 0)
    )

    XCTAssertEqual(
      navOSSCarPlayPublishedPosition(
        matchedCoordinate: nil,
        rawCoordinate: nil,
        matchedCourseDegrees: nil,
        speedMetersPerSecond: nil,
        source: .fix(capturedAt: 0),
        fallback: fallback
      ),
      fallback
    )
  }

  // Off-route clears the matched course, but the vehicle still has a real heading from GPS.
  // The CarPlay overlay renders `courseDegrees ?? 0`, so publishing nil here points the arrow
  // due north while the driver is travelling in some other direction.
  func testCarPlayPublishKeepsHeadingWhenOffRouteClearsMatchedCourse() {
    let published = navOSSCarPlayPublishedPosition(
      matchedCoordinate: nil,
      rawCoordinate: NavigationCoordinate(latitude: 51.0447, longitude: -114.0719),
      matchedCourseDegrees: nil,
      rawCourseDegrees: 118,
      speedMetersPerSecond: 14,
      source: .fix(capturedAt: 0),
      fallback: nil
    )

    XCTAssertEqual(published?.courseDegrees, 118)
  }

  func testCarPlayPublishPrefersMatchedCourseOverRawCourse() {
    let published = navOSSCarPlayPublishedPosition(
      matchedCoordinate: NavigationCoordinate(latitude: 51.0447, longitude: -114.0719),
      rawCoordinate: NavigationCoordinate(latitude: 51.0447, longitude: -114.0719),
      matchedCourseDegrees: 90,
      rawCourseDegrees: 118,
      speedMetersPerSecond: 14,
      source: .fix(capturedAt: 0),
      fallback: nil
    )

    XCTAssertEqual(published?.courseDegrees, 90)
  }

  func testCarPlayConeHeadingPrefersCompassThenCourse() {
    XCTAssertEqual(
      navOSSCarPlayConeHeadingDegrees(
        compassHeadingDegrees: 42,
        fallbackCourseDegrees: 128
      ),
      42
    )
    XCTAssertEqual(
      navOSSCarPlayConeHeadingDegrees(
        compassHeadingDegrees: nil,
        fallbackCourseDegrees: 128
      ),
      128
    )
    XCTAssertEqual(
      navOSSCarPlayConeHeadingDegrees(
        compassHeadingDegrees: 360,
        fallbackCourseDegrees: 128
      ),
      128
    )
  }

  // MARK: - Vehicle render link lifecycle

  /// With no link yet there is nothing to reuse.
  func testDisplayLinkIsCreatedWhenAbsent() {
    XCTAssertEqual(
      navOSSCarPlayDisplayLinkAction(hasLink: false, linkedScreenMatchesWindow: false),
      .create
    )
    XCTAssertEqual(
      navOSSCarPlayDisplayLinkAction(hasLink: false, linkedScreenMatchesWindow: true),
      .create
    )
  }

  /// A link already driven by the window's own display keeps running; rebuilding every fix would
  /// drop frames for nothing.
  func testDisplayLinkIsKeptWhileItMatchesTheWindowScreen() {
    XCTAssertEqual(
      navOSSCarPlayDisplayLinkAction(hasLink: true, linkedScreenMatchesWindow: true),
      .keep
    )
  }

  /// A link left behind on another display is the reported freeze: bound to the handset, it stops
  /// firing the moment that screen sleeps, so it must be replaced rather than reused.
  func testDisplayLinkIsRebuiltWhenItsScreenNoLongerMatches() {
    XCTAssertEqual(
      navOSSCarPlayDisplayLinkAction(hasLink: true, linkedScreenMatchesWindow: false),
      .rebuild
    )
  }

  // MARK: - Road-following position between fixes

  /// Where the vehicle is drawn `progress` of the way along the road from one fix to the next, the
  /// way `NavOSSCarPlayVehicleMotion` places it: both fixes resolved onto the road, then a point
  /// and the road's windowed bearing at that distance.
  private func roadPoint(
    from origin: NavOSSCarPlayCoordinate,
    to destination: NavOSSCarPlayCoordinate,
    along geometry: [NavOSSCarPlayCoordinate],
    progress: Double
  ) -> (coordinate: NavOSSCarPlayCoordinate, bearingDegrees: Double)? {
    let path = NavOSSCarPlayRoutePath(geometry)
    let maxOffset = navOSSCarPlayPathInterpolationMaxOffsetMeters
    guard let start = path.distanceAlong(origin, maxOffsetMeters: maxOffset),
      let end = path.distanceAlong(destination, maxOffsetMeters: maxOffset)
    else { return nil }
    return path.pointAlongRoad(atDistance: start + (end - start) * progress)
  }

  /// A right-angle corner: 700 m east, then north. `cornerRouteOrigin` sits 100 m before the
  /// corner and `cornerRouteDestination` 100 m after it, so half the animation span is exactly the
  /// corner vertex.
  private var cornerRoute: [NavOSSCarPlayCoordinate] {
    [
      NavOSSCarPlayCoordinate(latitude: 51.0400, longitude: -114.0800),
      NavOSSCarPlayCoordinate(latitude: 51.0400, longitude: -114.0700),
      NavOSSCarPlayCoordinate(latitude: 51.0450, longitude: -114.0700),
    ]
  }
  private var cornerRouteOrigin: NavOSSCarPlayCoordinate {
    NavOSSCarPlayCoordinate(latitude: 51.0400, longitude: -114.071427)
  }
  private var cornerRouteDestination: NavOSSCarPlayCoordinate {
    NavOSSCarPlayCoordinate(latitude: 51.040898, longitude: -114.0700)
  }

  /// The vehicle must round the corner on the road. A straight line between the same two fixes
  /// cuts the bend, putting the vehicle roughly 70 m into the block it is driving around before it
  /// snaps back onto the carriageway.
  func testPathInterpolationRoundsCornerInsteadOfCuttingIt() {
    let midpoint = roadPoint(
      from: cornerRouteOrigin,
      to: cornerRouteDestination,
      along: cornerRoute,
      progress: 0.5
    )

    XCTAssertEqual(midpoint?.coordinate.latitude ?? 0, 51.0400, accuracy: 1e-5)
    XCTAssertEqual(midpoint?.coordinate.longitude ?? 0, -114.0700, accuracy: 1e-5)

    let chordLatitude =
      (cornerRouteOrigin.latitude + cornerRouteDestination.latitude) / 2
    XCTAssertGreaterThan(abs(chordLatitude - 51.0400), 1e-4)
  }

  /// Planar separation, using the same local metre conversion as the geometry helpers.
  private func metresBetween(
    _ start: NavOSSCarPlayCoordinate,
    _ end: NavOSSCarPlayCoordinate
  ) -> Double {
    let latitudeScale = 111_320.0
    let longitudeScale = latitudeScale * cos(start.latitude * .pi / 180)
    return hypot(
      (end.longitude - start.longitude) * longitudeScale,
      (end.latitude - start.latitude) * latitudeScale
    )
  }

  /// The arrow must turn *while* the vehicle travels the bend.
  ///
  /// Sampling one point on each leg cannot show this: it reads the same whether the arrow rotates
  /// across the corner or snaps 90° in a single frame at the vertex, which is what a bare segment
  /// bearing does.
  ///
  /// The bound is degrees per metre travelled, not degrees per frame, so it measures the geometry
  /// rather than how finely this test happens to sample it. A quarter turn spread across the
  /// bearing window is `90 / (2 * window)` on average; the ceiling here leaves room for the peak
  /// without admitting a snap, which concentrates the same 90° into centimetres.
  func testPathInterpolationRotatesThroughTheTurnWithoutSnapping() {
    // Seven metres either side of the corner, so the span is one fix interval at 50 km/h.
    let approach = NavOSSCarPlayCoordinate(latitude: 51.0400, longitude: -114.07009998)
    let exit = NavOSSCarPlayCoordinate(latitude: 51.04006288, longitude: -114.0700)
    let frames = 30

    var samples: [(coordinate: NavOSSCarPlayCoordinate, bearingDegrees: Double)] = []
    for step in 0...frames {
      guard
        let sample = roadPoint(
          from: approach,
          to: exit,
          along: cornerRoute,
          progress: Double(step) / Double(frames)
        )
      else {
        return XCTFail("no interpolation at frame \(step)")
      }
      samples.append(sample)
    }

    // Enters heading east, leaves heading north.
    XCTAssertGreaterThan(samples.first?.bearingDegrees ?? 0, 80)
    XCTAssertLessThan(samples.last?.bearingDegrees ?? 90, 10)

    let averageDegreesPerMetre = 90 / (2 * navOSSCarPlayBearingWindowMeters)
    let ceilingDegreesPerMetre = averageDegreesPerMetre * 1.6
    var worstDegreesPerMetre = 0.0
    var turningMetres = 0.0
    for (start, end) in zip(samples, samples.dropFirst()) {
      let travelled = metresBetween(start.coordinate, end.coordinate)
      guard travelled > 0 else { continue }
      let turned = abs(
        ((end.bearingDegrees - start.bearingDegrees + 540).truncatingRemainder(dividingBy: 360))
          - 180
      )
      worstDegreesPerMetre = max(worstDegreesPerMetre, turned / travelled)
      if turned > 0.5 { turningMetres += travelled }
    }

    XCTAssertLessThan(
      worstDegreesPerMetre,
      ceilingDegreesPerMetre,
      "the arrow turned \(worstDegreesPerMetre)°/m, so it is snapping rather than rounding"
    )
    // The turn is delivered over road, not at a point.
    XCTAssertGreaterThan(turningMetres, navOSSCarPlayBearingWindowMeters)
  }

  /// A route shorter than the bearing window is spanned whole, and the window still governs the
  /// heading there.
  ///
  /// The route bends 90° at its midpoint, roughly two metres along each leg. Measuring across the
  /// clamped window reads the through-direction, 45°; the bare segment bearing under the vehicle
  /// would read 90°. Asserting the windowed value is what makes this test discriminating — a
  /// straight short route reads the same either way and would prove nothing.
  func testPathInterpolationSpansAShortRouteWhole() {
    let corner = NavOSSCarPlayCoordinate(latitude: 51.0400, longitude: -114.06997)
    let shortRoute = [
      NavOSSCarPlayCoordinate(latitude: 51.0400, longitude: -114.0700),
      corner,
      NavOSSCarPlayCoordinate(latitude: 51.04001886, longitude: -114.06997),
    ]

    let sample = roadPoint(
      from: shortRoute[0],
      to: shortRoute[2],
      along: shortRoute,
      progress: 0.5
    )

    // Halfway along the route is the corner itself.
    XCTAssertEqual(sample?.coordinate.latitude ?? 0, corner.latitude, accuracy: 1e-6)
    XCTAssertEqual(sample?.coordinate.longitude ?? 0, corner.longitude, accuracy: 1e-6)
    XCTAssertEqual(sample?.bearingDegrees ?? -1, 45, accuracy: 2)
  }

  /// Every intermediate frame stays on the carriageway, not just the sampled ones.
  func testPathInterpolationStaysOnTheRoadForTheWholeSpan() {
    for step in 0...20 {
      let progress = Double(step) / 20
      guard
        let point = roadPoint(
          from: cornerRouteOrigin,
          to: cornerRouteDestination,
          along: cornerRoute,
          progress: progress
        )?.coordinate
      else {
        return XCTFail("no interpolation at progress \(progress)")
      }
      let onEastLeg = abs(point.latitude - 51.0400) < 1e-5
      let onNorthLeg = abs(point.longitude - (-114.0700)) < 1e-5
      XCTAssertTrue(onEastLeg || onNorthLeg, "left the road at progress \(progress)")
    }
  }

  /// An off-route vehicle must not be dragged onto a road it is not on: a fix that far from the
  /// route is not resolved onto it, and the vehicle is drawn off the road instead.
  func testPathInterpolationRefusesOffRouteEndpoints() {
    XCTAssertNil(
      roadPoint(
        from: NavOSSCarPlayCoordinate(latitude: 51.0500, longitude: -114.0800),
        to: cornerRouteDestination,
        along: cornerRoute,
        progress: 0.5
      )
    )
  }

  /// On a straight road the result must match the straight line it replaces.
  func testPathInterpolationMatchesStraightLineOnAStraightRoad() {
    let straight = [
      NavOSSCarPlayCoordinate(latitude: 51.0400, longitude: -114.0800),
      NavOSSCarPlayCoordinate(latitude: 51.0400, longitude: -114.0700),
    ]
    let origin = NavOSSCarPlayCoordinate(latitude: 51.0400, longitude: -114.0790)
    let destination = NavOSSCarPlayCoordinate(latitude: 51.0400, longitude: -114.0750)

    let midpoint = roadPoint(
      from: origin,
      to: destination,
      along: straight,
      progress: 0.5
    )

    XCTAssertEqual(midpoint?.coordinate.latitude ?? 0, 51.0400, accuracy: 1e-6)
    XCTAssertEqual(midpoint?.coordinate.longitude ?? 0, -114.0770, accuracy: 1e-5)
    XCTAssertEqual(midpoint?.bearingDegrees ?? -1, 90, accuracy: 0.5)
  }

  func testHeadingOnlyUpdateKeepsLastLocationPosition() {
    // A parked turn can deliver this heading without a new CLLocation sample.
    let previous = NavOSSCarPlayPosition(
      coordinate: NavOSSCarPlayCoordinate(latitude: 51.0447, longitude: -114.0719),
      courseDegrees: 128,
      compassHeadingDegrees: 42,
      speedMetersPerSecond: 0,
      source: .fix(capturedAt: 0)
    )

    let published = navOSSCarPlayPositionApplyingCompassHeading(217, to: previous)

    XCTAssertEqual(published?.coordinate, previous.coordinate)
    XCTAssertEqual(published?.courseDegrees, previous.courseDegrees)
    XCTAssertEqual(published?.speedMetersPerSecond, previous.speedMetersPerSecond)
    XCTAssertEqual(published?.compassHeadingDegrees, 217)
    XCTAssertNil(navOSSCarPlayPositionApplyingCompassHeading(217, to: nil))
  }

  func testRouteBearingSuppliesHeadingForOnRouteVehicleWithNoCourse() {
    // Due-east leg then a due-north leg.
    let geometry = [
      NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.08),
      NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.07),
      NavOSSCarPlayCoordinate(latitude: 51.05, longitude: -114.07),
    ]

    let onEastLeg = navOSSRouteBearingDegrees(
      near: NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.075),
      in: geometry
    )
    XCTAssertNotNil(onEastLeg)
    XCTAssertEqual(onEastLeg ?? 0, 90, accuracy: 1)

    let onNorthLeg = navOSSRouteBearingDegrees(
      near: NavOSSCarPlayCoordinate(latitude: 51.045, longitude: -114.07),
      in: geometry
    )
    XCTAssertNotNil(onNorthLeg)
    XCTAssertEqual(onNorthLeg ?? 0, 0, accuracy: 1)
  }

  func testRouteBearingIsWithheldWhenVehicleIsFarOffRoute() {
    let geometry = [
      NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.08),
      NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.07),
    ]

    // ~111 m north of the route: beyond the 35 m gate, so no heading may be inferred.
    XCTAssertNil(
      navOSSRouteBearingDegrees(
        near: NavOSSCarPlayCoordinate(latitude: 51.041, longitude: -114.075),
        in: geometry
      )
    )
    // Just inside the gate still resolves.
    XCTAssertNotNil(
      navOSSRouteBearingDegrees(
        near: NavOSSCarPlayCoordinate(latitude: 51.0402, longitude: -114.075),
        in: geometry
      )
    )
  }

  func testRouteBearingRejectsDegenerateGeometry() {
    let duplicate = NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.08)
    XCTAssertNil(navOSSRouteBearingDegrees(near: duplicate, in: [duplicate]))
    XCTAssertNil(navOSSRouteBearingDegrees(near: duplicate, in: [duplicate, duplicate]))
  }

  func testPersistedNavigationWaitsForValidatedLocation() {
    func decision(
      distance: Double?, accuracy: Double?, offRoute: Bool = false, matched: Bool = true,
      passConfirmed: Bool = true, ending: NavOSSTripEndReason? = nil
    ) -> NavOSSPersistedNavigationDecision {
      navOSSPersistedNavigationDecision(
        NavigationSnapshot(
          distanceFromRouteMeters: distance,
          horizontalAccuracyMeters: accuracy,
          isOffRoute: offRoute,
          matchedCoordinate: matched ? NavigationCoordinate(latitude: 51, longitude: -114) : nil,
          matchedCourseDegrees: nil,
          phase: .tracking,
          rawCoordinate: NavigationCoordinate(latitude: 51, longitude: -114),
          routeProgress: 0,
          routeVersion: 1,
          sequence: 1,
          isPassConfirmed: passConfirmed
        ),
        ending: ending
      )
    }
    XCTAssertEqual(decision(distance: nil, accuracy: nil), .wait)
    XCTAssertEqual(decision(distance: 80, accuracy: 80), .wait)
    XCTAssertEqual(decision(distance: 80, accuracy: 80, ending: .restoredTripTooFar), .wait)
    XCTAssertEqual(decision(distance: 10, accuracy: 5), .publish)
    XCTAssertEqual(decision(distance: 10, accuracy: 5, matched: false), .wait)
    XCTAssertEqual(decision(distance: 10, accuracy: 5, passConfirmed: false), .wait)
    // Off the road, not yet off route: still leaving, as mid-trip. Off route: published, to be
    // rerouted.
    XCTAssertEqual(decision(distance: 80, accuracy: 5, matched: false), .wait)
    XCTAssertEqual(decision(distance: 80, accuracy: 5, offRoute: true), .publish)
    XCTAssertEqual(decision(distance: 10, accuracy: 5, offRoute: true), .publish)
    XCTAssertEqual(
      decision(distance: 80, accuracy: 5, ending: .restoredTripArrived), .end(.restoredTripArrived))
  }

  /// Why a restored trip ends on its first accurate fix: beside its destination when nearly done, or further from
  /// the route than 45 m/s since the checkpoint (plus both uncertainties) allows. Nothing ends a
  /// fix on the road, one without a capture time to measure from, or a trip without progress.
  func testARestoredTripEndsOnlyBesideItsDestinationOrBeyondAnyDrive() {
    let saved = NavigationResumeContext(
      alongMeters: 500, highWaterAlongMeters: 500, uncertaintyMeters: 10, timestamp: 1_000,
      speedMetersPerSecond: 20, arrivalDeferral: nil)
    func ending(
      route: Double, destination: Double = 5_000, at time: TimeInterval? = 1_020,
      saved: NavigationResumeContext? = saved, remaining: Double? = nil
    ) -> NavOSSTripEndReason? {
      navOSSRestoredTripEnding(
        distanceFromRouteMeters: route, distanceFromDestinationMeters: destination,
        accuracyMeters: 5, fixTimestamp: time, saved: saved, checkpointRemainingMeters: remaining)
    }
    // 20 s at 45 m/s, plus 10 m and 5 m.
    XCTAssertNil(ending(route: 915))
    XCTAssertEqual(ending(route: 916), .restoredTripTooFar)
    XCTAssertNil(ending(route: 40), "on the road")
    XCTAssertNil(ending(route: 50_000, at: nil), "no capture time")
    XCTAssertNil(ending(route: 50_000, at: 1_000), "not after the checkpoint")
    XCTAssertNil(ending(route: 50_000, saved: nil), "no progress")
    // Beside the destination: arrived only from a checkpoint with at most 500 m left (and no
    // stop, which the engine passes as no remaining distance), never without progress.
    XCTAssertEqual(ending(route: 100, destination: 255, remaining: 500), .restoredTripArrived)
    XCTAssertNil(ending(route: 100, destination: 256, remaining: 500))
    XCTAssertNil(ending(route: 100, destination: 100, remaining: 501))
    XCTAssertNil(ending(route: 100, destination: 100, remaining: nil))
    XCTAssertNil(ending(route: 100, destination: 100, saved: nil, remaining: 100))
  }

  func testNavigationSessionDerivesGuidanceFromMatchedProgress() throws {
    let session = NavigationSession()
    let trip = makeNavigationSessionTrip()

    let initial = try session.start(trip)
    XCTAssertEqual(initial.guidance?.instruction, "Turn right")
    XCTAssertEqual(initial.guidance?.distanceToManeuverMeters, 500)
    XCTAssertEqual(initial.guidance?.remainingDistanceMeters, 2_000)

    let progressed = try session.updateLocation(
      NavigationLocationSample(
        coordinate: NavigationCoordinate(latitude: 51.045, longitude: -114.075),
        courseDegrees: 32,
        horizontalAccuracyMeters: 5
      )
    )

    XCTAssertEqual(progressed.guidance?.instruction, "Turn right")
    XCTAssertLessThan(progressed.guidance?.distanceToManeuverMeters ?? 500, 500)
    XCTAssertLessThan(progressed.guidance?.remainingDurationSeconds ?? 180, 180)
  }

  func testNavigationSessionPublishesArrivalAndClears() throws {
    let session = NavigationSession()
    let trip = makeNavigationSessionTrip()
    _ = try session.start(trip)
    let destination = NavigationLocationSample(
      coordinate: NavigationCoordinate(latitude: 51.13, longitude: -114.01),
      courseDegrees: 32,
      horizontalAccuracyMeters: 5
    )

    _ = try session.updateLocation(destination)
    let arrived = try session.updateLocation(destination)

    XCTAssertEqual(arrived.snapshot.phase, .arrived)
    XCTAssertEqual(arrived.guidance?.phase, .arrived)
    XCTAssertEqual(arrived.guidance?.remainingDistanceMeters, 0)
    XCTAssertNil(session.clear().trip)
    XCTAssertThrowsError(try session.updateLocation(destination)) { error in
      XCTAssertEqual(error as? NavigationSessionError, .noActiveTrip)
    }
  }

  func testNavigationSessionRetainsActiveTripWhenReplacementRouteIsRejected() throws {
    let session = NavigationSession()
    let activeTrip = makeNavigationSessionTrip()
    _ = try session.start(activeTrip)
    let duplicateCoordinate = NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.08)
    let invalidReplacement = NavOSSCarPlayTrip(
      destination: activeTrip.destination,
      distanceMeters: activeTrip.distanceMeters,
      durationSeconds: activeTrip.durationSeconds,
      geometry: [duplicateCoordinate, duplicateCoordinate],
      id: "invalid-replacement",
      preferences: activeTrip.preferences,
      steps: activeTrip.steps
    )

    XCTAssertThrowsError(try session.start(invalidReplacement)) { error in
      XCTAssertEqual(error as? NavigationCoreError, .invalidRoute)
    }
    XCTAssertEqual(session.currentUpdate().trip, activeTrip)
    XCTAssertEqual(session.currentUpdate().snapshot.phase, .tracking)
  }

  func testManeuverSpeechWaitsForFreshLocationAndDistanceThresholds() {
    let planner = NavigationSpeechPlanner()
    let trip = makeNavigationSessionTrip()
    let distant = makeGuidance(distance: 900, duration: 80)

    XCTAssertNil(planner.prompt(trip: trip, guidance: distant, hasCurrentLocation: false))
    XCTAssertNil(planner.prompt(trip: trip, guidance: distant, hasCurrentLocation: true))

    let prepare = planner.prompt(
      trip: trip,
      guidance: makeGuidance(distance: 430, duration: 40),
      hasCurrentLocation: true
    )
    XCTAssertEqual(prepare?.key, "route-1:1:prepare")
    XCTAssertEqual(prepare?.text, "In 450 metres, turn right")
    XCTAssertNil(
      planner.prompt(
        trip: trip,
        guidance: makeGuidance(distance: 420, duration: 38),
        hasCurrentLocation: true
      ))

    let execute = planner.prompt(
      trip: trip,
      guidance: makeGuidance(distance: 60, duration: 8),
      hasCurrentLocation: true
    )
    XCTAssertEqual(execute?.key, "route-1:1:execute")
    XCTAssertEqual(execute?.text, "Turn right")
    XCTAssertNil(
      planner.prompt(
        trip: trip,
        guidance: makeGuidance(distance: 50, duration: 6),
        hasCurrentLocation: true
      ))
  }

  func testManeuverSpeechUsesTheManeuverStepsOwnVoiceInstruction() {
    let planner = NavigationSpeechPlanner()
    let trip = makeNavigationSessionTrip(
      currentSpokenInstruction: "Head north on Centre Street",
      nextSpokenInstruction: "Turn right onto Aspen Glen Way SW"
    )

    let execute = planner.prompt(
      trip: trip,
      guidance: makeGuidance(distance: 60, duration: 8),
      hasCurrentLocation: true
    )

    XCTAssertEqual(execute?.text, "Turn right onto Aspen Glen Way southwest")
  }

  func testCarPlayDistanceMeasurementUsesDrivingScaleUnits() {
    let nearby = navOSSCarPlayDistanceMeasurement(450)
    XCTAssertEqual(nearby.unit, .meters)
    XCTAssertEqual(nearby.value, 450)

    let route = navOSSCarPlayDistanceMeasurement(12_500)
    XCTAssertEqual(route.unit, .kilometers)
    XCTAssertEqual(route.value, 12.5)
  }

  func testCarPlayEndControlsFollowActiveTripAcrossTemplates() {
    let inactive = NavOSSCarPlayControlState(hasActiveTrip: false, searchVisible: false)
    XCTAssertEqual(inactive.mapControls, [.search, .recenter, .settings])
    XCTAssertEqual(inactive.trailingBarItems, [])
    XCTAssertFalse(inactive.returnToRootFromSearch)

    // Guidance: three map buttons; End is in the navigation bar, not on the map.
    let activeMap = NavOSSCarPlayControlState(hasActiveTrip: true, searchVisible: false)
    XCTAssertEqual(activeMap.mapControls, [.sound, .report, .overview])
    XCTAssertEqual(activeMap.trailingBarItems, [.end])
    XCTAssertFalse(activeMap.returnToRootFromSearch)

    let activeSearch = NavOSSCarPlayControlState(hasActiveTrip: true, searchVisible: true)
    XCTAssertEqual(activeSearch.trailingBarItems, [.end])
    XCTAssertTrue(activeSearch.returnToRootFromSearch)
  }

  func testTrafficCreditStaysReachableWithoutCrowdingEnd() {
    let credit = "Traffic: NavOSS drivers · updated 4:42 p.m."
    // Previewing routes: the credit is the only trailing button and shows in full.
    XCTAssertEqual(
      NavOSSCarPlayControlState(hasActiveTrip: false, searchVisible: false, trafficAttribution: credit)
        .trailingBarItems,
      [.trafficCredit(title: credit, credit: credit)])
    // Guiding: End first, the credit shortened beside it and shown in full when tapped.
    XCTAssertEqual(
      NavOSSCarPlayControlState(hasActiveTrip: true, searchVisible: false, trafficAttribution: credit)
        .trailingBarItems,
      [.end, .trafficCredit(title: "Traffic", credit: credit)])
    XCTAssertEqual(
      NavOSSCarPlayControlState(hasActiveTrip: true, searchVisible: false, trafficAttribution: "")
        .trailingBarItems,
      [.end])
  }

  func testNavigationAnnouncementsCanRemainMutedAcrossUpdates() {
    var state = NavOSSCarPlayAudioState()

    XCTAssertTrue(state.allowsAlerts)
    XCTAssertTrue(state.allowsManeuverGuidance)
    state.setMode(.alertsOnly)
    XCTAssertTrue(state.allowsAlerts)
    XCTAssertFalse(state.allowsManeuverGuidance)
    state.setMode(.muted)
    XCTAssertFalse(state.allowsAlerts)
    XCTAssertFalse(state.allowsManeuverGuidance)
  }

  func testInitialAudioStateRestoresPersistedModeWithoutCarPlay() throws {
    let suiteName = "NavOSSNavigationCoreTests.service-audio.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
    defer { defaults.removePersistentDomain(forName: suiteName) }
    let preferencesStore = NavOSSCarPlayPreferencesStore(defaults: defaults)
    preferencesStore.setAudioMode(.muted)

    let state = navOSSInitialCarPlayAudioState(preferencesStore: preferencesStore)

    XCTAssertEqual(state.mode, .muted)
  }

  func testCarPlayPreferencesPersistMapAndAudioChoices() throws {
    let suiteName = "NavOSSNavigationCoreTests.preferences.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
    defer { defaults.removePersistentDomain(forName: suiteName) }
    let store = NavOSSCarPlayPreferencesStore(defaults: defaults)

    XCTAssertEqual(store.load(), NavOSSCarPlayPreferences())
    store.setAppearance(.light)
    store.setAudioMode(.alertsOnly)
    store.setRoutePreferences(
      NavOSSRoutePreferences(
        avoidFerries: true,
        avoidHighways: true,
        avoidTolls: true,
        avoidUnpaved: true
      )
    )
    store.setMapOrientation(.northUp)
    store.setShowsPointsOfInterest(false)
    store.setVehicleMarker(.car)

    XCTAssertEqual(
      store.load(),
      NavOSSCarPlayPreferences(
        appearance: .light,
        audioMode: .alertsOnly,
        routePreferences: NavOSSRoutePreferences(
          avoidFerries: true,
          avoidHighways: true,
          avoidTolls: true,
          avoidUnpaved: true
        ),
        mapOrientation: .northUp,
        showsPointsOfInterest: false,
        vehicleMarker: .car
      )
    )
  }

  func testCarPlayPreferencesNotifyObserversAfterMutation() throws {
    let suiteName = "NavOSSNavigationCoreTests.preference-events.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
    defer { defaults.removePersistentDomain(forName: suiteName) }
    let notificationCenter = NotificationCenter()
    let store = NavOSSCarPlayPreferencesStore(
      defaults: defaults,
      notificationCenter: notificationCenter
    )
    let expectation = expectation(
      forNotification: .navOSSCarPlayPreferencesDidChange,
      object: store,
      notificationCenter: notificationCenter
    )

    store.setRoutePreferences(NavOSSRoutePreferences(avoidTolls: true))

    wait(for: [expectation], timeout: 0.1)
    XCTAssertTrue(store.load().routePreferences.avoidTolls)
  }

  func testCarPlayPositionValidatesCurrentSpeed() {
    let coordinate = NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.08)

    XCTAssertTrue(
      NavOSSCarPlayPosition(
        coordinate: coordinate,
        courseDegrees: 90,
        speedMetersPerSecond: 13.5,
        source: .fix(capturedAt: 0)
      ).isValid
    )
    XCTAssertFalse(
      NavOSSCarPlayPosition(
        coordinate: coordinate,
        courseDegrees: 90,
        speedMetersPerSecond: -1,
        source: .fix(capturedAt: 0)
      ).isValid
    )
  }

  func testCarPlayPositionValidatesCompassHeading() {
    let coordinate = NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.08)

    XCTAssertTrue(
      NavOSSCarPlayPosition(
        coordinate: coordinate,
        courseDegrees: 90,
        compassHeadingDegrees: 180,
        speedMetersPerSecond: 13.5,
        source: .fix(capturedAt: 0)
      ).isValid
    )
    XCTAssertFalse(
      NavOSSCarPlayPosition(
        coordinate: coordinate,
        courseDegrees: 90,
        compassHeadingDegrees: 360,
        speedMetersPerSecond: 13.5,
        source: .fix(capturedAt: 0)
      ).isValid
    )
    XCTAssertFalse(
      NavOSSCarPlayPosition(
        coordinate: coordinate,
        courseDegrees: 90,
        compassHeadingDegrees: .infinity,
        speedMetersPerSecond: 13.5,
        source: .fix(capturedAt: 0)
      ).isValid
    )
  }

  func testNavigationRouteOriginRequiresFreshAccurateMovementForHeading() {
    let coordinate = NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.08)
    let moving = navOSSNavigationRouteOrigin(
      coordinate: coordinate,
      courseDegrees: 25,
      speedMetersPerSecond: 8,
      horizontalAccuracyMeters: 8,
      ageSeconds: 15
    )
    let stationary = navOSSNavigationRouteOrigin(
      coordinate: coordinate,
      courseDegrees: 25,
      speedMetersPerSecond: 0,
      horizontalAccuracyMeters: 8,
      ageSeconds: 0
    )

    XCTAssertEqual(moving?.headingDegrees, 25)
    XCTAssertNil(stationary?.headingDegrees)
    XCTAssertNil(
      navOSSNavigationRouteOrigin(
        coordinate: coordinate,
        courseDegrees: 25,
        speedMetersPerSecond: 8,
        horizontalAccuracyMeters: 8,
        ageSeconds: 15.01
      )
    )
    XCTAssertNil(
      navOSSNavigationRouteOrigin(
        coordinate: coordinate,
        courseDegrees: 25,
        speedMetersPerSecond: 8,
        horizontalAccuracyMeters: 100.01,
        ageSeconds: 0
      )
    )
  }

  func testNavigationLocationRejectsStaleAndOutOfOrderCallbacks() {
    XCTAssertTrue(
      navOSSShouldAcceptNavigationLocation(
        candidateTimestamp: 995,
        latestTimestamp: 990,
        nowTimestamp: 1_000
      )
    )
    XCTAssertFalse(
      navOSSShouldAcceptNavigationLocation(
        candidateTimestamp: 984.99,
        latestTimestamp: nil,
        nowTimestamp: 1_000
      )
    )
    XCTAssertFalse(
      navOSSShouldAcceptNavigationLocation(
        candidateTimestamp: 995,
        latestTimestamp: 996,
        nowTimestamp: 1_000
      )
    )
  }

  func testCarPlayReportsStayPrivateBoundedAndExpire() throws {
    let suiteName = "NavOSSNavigationCoreTests.reports.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
    defer { defaults.removePersistentDomain(forName: suiteName) }
    let store = NavOSSCarPlayReportStore(
      defaults: defaults,
      expirationInterval: 120,
      maximumDrafts: 2
    )
    let now = Date(timeIntervalSince1970: 1_000)
    let coordinate = NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.07)

    XCTAssertNotNil(store.record(.collision, coordinate: coordinate, now: now))
    XCTAssertNotNil(store.record(.pothole, coordinate: coordinate, now: now.addingTimeInterval(1)))
    XCTAssertNotNil(
      store.record(.slowTraffic, coordinate: coordinate, now: now.addingTimeInterval(2))
    )
    XCTAssertEqual(
      store.load(now: now.addingTimeInterval(3)).map(\.type),
      [
        .slowTraffic, .pothole,
      ])
    XCTAssertTrue(store.load(now: now.addingTimeInterval(123)).isEmpty)
  }

  func testCarPlayRemainingRouteGeometryDeletesTravelledTrail() throws {
    let geometry = [
      NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.10),
      NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.08),
      NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.06),
    ]
    let matchedCoordinate = NavOSSCarPlayCoordinate(latitude: 51.0401, longitude: -114.079)

    let remaining = navOSSRemainingRouteGeometry(
      geometry,
      routeProgress: 0.6,
      matchedCoordinate: matchedCoordinate
    )

    XCTAssertEqual(remaining.first, matchedCoordinate)
    XCTAssertEqual(remaining.last, geometry.last)
    XCTAssertEqual(remaining.count, 2)
    XCTAssertFalse(remaining.contains(geometry[0]))
  }

  // The CarPlay map controller passes `routeProgress` from the current snapshot but
  // `matchedCoordinate` from `renderedPosition`, which is a straight-line interpolation that
  // lags the snapshot. When the two straddle a corner, every vertex between them is dropped
  // and the polyline draws a straight connector across the turn.
  func testCarPlayRemainingRouteGeometryKeepsCornerWhenMatchedCoordinateLagsProgress() {
    // 700 m east, then a 90 degree left turn and 1112 m north.
    let start = NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.08)
    let corner = NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.07)
    let end = NavOSSCarPlayCoordinate(latitude: 51.05, longitude: -114.07)
    let geometry = [start, corner, end]

    // Interpolated puck still 70 m short of the corner (~35% of the route).
    let laggingMatchedCoordinate = NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.071)
    // Snapshot progress has already rounded the corner (~45% of the route).
    let remaining = navOSSRemainingRouteGeometry(
      geometry,
      routeProgress: 0.45,
      matchedCoordinate: laggingMatchedCoordinate
    )

    XCTAssertEqual(remaining.first, laggingMatchedCoordinate)
    XCTAssertEqual(remaining.last, end)
    XCTAssertTrue(
      remaining.contains(corner),
      "The corner vertex must survive so the route line follows the road instead of "
        + "cutting straight across the turn. Got \(remaining)."
    )
  }

  /// A parked driver rotating the car produces heading callbacks with no new location. The cone
  /// must turn anyway, so the resolved cone bearing has to change while the apex does not.
  func testCarPlayConeRotatesOnHeadingOnlyUpdateWithUnchangedApex() {
    let coordinate = NavOSSCarPlayCoordinate(latitude: 51.0447, longitude: -114.0719)
    let parked = NavOSSCarPlayPosition(
      coordinate: coordinate,
      courseDegrees: nil,
      compassHeadingDegrees: 90,
      speedMetersPerSecond: 0,
      source: .fix(capturedAt: 0)
    )
    let afterRotating = NavOSSCarPlayPosition(
      coordinate: coordinate,
      courseDegrees: nil,
      compassHeadingDegrees: 200,
      speedMetersPerSecond: 0,
      source: .fix(capturedAt: 0)
    )

    let before = navOSSCarPlayConeHeadingDegrees(
      compassHeadingDegrees: parked.compassHeadingDegrees,
      fallbackCourseDegrees: nil
    )
    let after = navOSSCarPlayConeHeadingDegrees(
      compassHeadingDegrees: afterRotating.compassHeadingDegrees,
      fallbackCourseDegrees: nil
    )

    XCTAssertEqual(parked.coordinate, afterRotating.coordinate)
    XCTAssertEqual(before, 90)
    XCTAssertEqual(after, 200)
  }

  /// Driving with a course but no compass must still draw a cone rather than nothing.
  func testCarPlayConeFallsBackToCourseWhenCompassIsAbsent() {
    XCTAssertEqual(
      navOSSCarPlayConeHeadingDegrees(compassHeadingDegrees: nil, fallbackCourseDegrees: 275),
      275
    )
  }

  func testCarPlayRemainingRouteGeometryKeepsVisibleFinalSegmentAtCompletion() {
    let geometry = [
      NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.10),
      NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.08),
      NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.06),
    ]

    let remaining = navOSSRemainingRouteGeometry(geometry, routeProgress: 1)

    XCTAssertEqual(remaining, Array(geometry.suffix(2)))
    XCTAssertNotEqual(remaining.first, remaining.last)
  }

  func testCarPlayRemainingWaypointsDropsVisitedStops() {
    let geometry = [
      NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.10),
      NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.08),
      NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.06),
      NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.04),
    ]
    let visited = NavOSSCarPlayDestination(
      id: "visited",
      label: "Visited stop",
      latitude: 51.04,
      longitude: -114.08,
      name: "Visited"
    )
    let upcoming = NavOSSCarPlayDestination(
      id: "upcoming",
      label: "Upcoming stop",
      latitude: 51.04,
      longitude: -114.04,
      name: "Upcoming"
    )
    let trip = makeNavigationSessionTrip(geometry: geometry, waypoints: [visited, upcoming])

    XCTAssertEqual(navOSSRemainingWaypoints(in: trip, after: 0.5), [upcoming])
  }

  func testCarPlayRemainingWaypointsKeepsStopUntilProgressReachesIt() {
    let geometry = [
      NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.10),
      NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.08),
      NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.06),
      NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.04),
    ]
    let firstStop = NavOSSCarPlayDestination(
      id: "first-stop",
      label: "First stop",
      latitude: 51.04,
      longitude: -114.08,
      name: "First stop"
    )
    let trip = makeNavigationSessionTrip(geometry: geometry, waypoints: [firstStop])

    XCTAssertEqual(navOSSRemainingWaypoints(in: trip, after: 0.3315), [firstStop])
    XCTAssertTrue(navOSSRemainingWaypoints(in: trip, after: 0.334).isEmpty)
  }

  func testCarPlayRemainingWaypointsProjectsOffRoadStopOntoSparseSegment() {
    let geometry = [
      NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.10),
      NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.00),
    ]
    let midpointStop = NavOSSCarPlayDestination(
      id: "midpoint",
      label: "Off-road midpoint stop",
      latitude: 51.041,
      longitude: -114.05,
      name: "Midpoint"
    )
    let trip = makeNavigationSessionTrip(geometry: geometry, waypoints: [midpointStop])

    XCTAssertEqual(navOSSRemainingWaypoints(in: trip, after: 0.4), [midpointStop])
    XCTAssertTrue(navOSSRemainingWaypoints(in: trip, after: 0.6).isEmpty)
  }

  func testCarPlayTripStoreRejectsStaleNavigationPublications() {
    let store = NavOSSCarPlayTripStore(notificationCenter: NotificationCenter())
    let firstTrip = makeNavigationSessionTrip()
    let secondTrip = makeNavigationSessionTrip(id: "route-2")
    let firstGuidance = makeGuidance(distance: 300, duration: 30)
    let secondGuidance = makeGuidance(distance: 200, duration: 20)
    let firstPosition = NavOSSCarPlayPosition(
      coordinate: NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.08),
      courseDegrees: 90,
      source: .fix(capturedAt: 0)
    )
    let secondPosition = NavOSSCarPlayPosition(
      coordinate: NavOSSCarPlayCoordinate(latitude: 51.05, longitude: -114.07),
      courseDegrees: 45,
      source: .fix(capturedAt: 0)
    )

    store.publishNavigationState(
      trip: firstTrip,
      guidance: firstGuidance,
      position: firstPosition,
      routeProgress: 0.25,
      generation: 4,
      sequence: 10
    )
    store.clearTrip(generation: 5, sequence: 11)
    store.publishNavigationState(
      trip: firstTrip,
      guidance: firstGuidance,
      position: firstPosition,
      routeProgress: 0.5,
      generation: 4,
      sequence: 12
    )
    XCTAssertNil(store.snapshot().trip)

    store.publishNavigationState(
      trip: secondTrip,
      guidance: secondGuidance,
      position: secondPosition,
      routeProgress: 0.75,
      generation: 6,
      sequence: 20
    )
    store.publishNavigationState(
      trip: firstTrip,
      guidance: firstGuidance,
      position: firstPosition,
      routeProgress: 0.5,
      generation: 6,
      sequence: 19
    )
    XCTAssertEqual(store.snapshot().trip, secondTrip)
    XCTAssertEqual(store.snapshot().guidance, secondGuidance)
    XCTAssertEqual(store.snapshot().position, secondPosition)
    XCTAssertEqual(store.snapshot().routeProgress, 0.75)
  }

  /// A trip under way without a maneuver (a restored trip finding its place or off its route)
  /// is still under way for CarPlay; a trip with neither guidance nor a reason is not, and a
  /// reason never stands beside guidance or without a trip.
  func testCarPlayStateTellsATripUnderWayFromAManeuverToShow() {
    let trip = makeNavigationSessionTrip()
    let guidance = makeGuidance(distance: 300, duration: 30)
    XCTAssertTrue(NavOSSCarPlayState(connected: true, guidance: guidance, trip: trip).isNavigating)
    for pause in [NavOSSCarPlayTripPause.locating, .rerouting, .proceedToRoute] {
      let state = NavOSSCarPlayState(connected: true, guidance: nil, trip: trip, tripPause: pause)
      XCTAssertTrue(state.isNavigating)
      XCTAssertEqual(state.tripPause, pause)
    }
    XCTAssertFalse(NavOSSCarPlayState(connected: true, guidance: nil, trip: trip).isNavigating)
    // One line on an 800x480 head unit.
    XCTAssertEqual(navOSSCarPlayTripPauseDescription(.locating), "Finding your place")
    XCTAssertEqual(navOSSCarPlayTripPauseDescription(.rerouting), "Finding a new route")
    XCTAssertEqual(navOSSCarPlayTripPauseDescription(.proceedToRoute), "Off route")
    XCTAssertNil(
      NavOSSCarPlayState(connected: true, guidance: guidance, trip: trip, tripPause: .rerouting)
        .tripPause)
    XCTAssertNil(
      NavOSSCarPlayState(connected: true, guidance: nil, trip: nil, tripPause: .rerouting)
        .tripPause)

    let store = NavOSSCarPlayTripStore(notificationCenter: NotificationCenter())
    store.publishNavigationState(
      trip: trip, guidance: nil, tripPause: .proceedToRoute, generation: 1, sequence: 1)
    store.setConnected(true)
    XCTAssertEqual(store.snapshot().tripPause, .proceedToRoute)
    XCTAssertTrue(store.snapshot().isNavigating)
    store.publishNavigationState(trip: trip, guidance: guidance, generation: 1, sequence: 2)
    XCTAssertNil(store.snapshot().tripPause)
  }

  func testActiveTripStoreExpiresAndClearsTransientRoute() throws {
    let suiteName = "NavOSSActiveTripStoreTests.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
    defer { defaults.removePersistentDomain(forName: suiteName) }
    var now = Date(timeIntervalSince1970: 1_000)
    let store = NavOSSActiveTripStore(
      defaults: defaults,
      key: "active-trip",
      expirationInterval: 60,
      clock: { now }
    )
    let trip = makeNavigationSessionTrip()

    store.save(trip)
    XCTAssertEqual(store.load(), trip)
    now = now.addingTimeInterval(61)
    XCTAssertNil(store.load())

    store.save(trip)
    store.clear()
    XCTAssertNil(store.load())
  }

  func testCarPlayRouteNamesDescribeDistinctMajorRoads() {
    let sharedStart = NavOSSCarPlayRouteStep(
      distanceMeters: 300,
      durationSeconds: 30,
      geometry: [
        NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.08),
        NavOSSCarPlayCoordinate(latitude: 51.05, longitude: -114.07),
      ],
      instruction: "Head east",
      maneuverType: "depart",
      roadName: "17 Avenue SW"
    )
    let glenmoreRoute = makeNavigationSessionTrip(
      id: "glenmore",
      steps: [
        sharedStart,
        NavOSSCarPlayRouteStep(
          distanceMeters: 1_650,
          durationSeconds: 120,
          geometry: [
            NavOSSCarPlayCoordinate(latitude: 51.05, longitude: -114.07),
            NavOSSCarPlayCoordinate(latitude: 51.13, longitude: -114.01),
          ],
          instruction: "Continue east",
          maneuverType: "straight",
          roadName: "Glenmore Trail"
        ),
        NavOSSCarPlayRouteStep(
          distanceMeters: 50,
          durationSeconds: 10,
          geometry: [
            NavOSSCarPlayCoordinate(latitude: 51.12, longitude: -114.02),
            NavOSSCarPlayCoordinate(latitude: 51.13, longitude: -114.01),
          ],
          instruction: "Take the ramp",
          maneuverType: "right",
          roadName: "Airport Ramp"
        ),
      ]
    )
    let stoneyRoute = makeNavigationSessionTrip(
      id: "stoney",
      steps: [
        sharedStart,
        NavOSSCarPlayRouteStep(
          distanceMeters: 1_700,
          durationSeconds: 125,
          geometry: [
            NavOSSCarPlayCoordinate(latitude: 51.05, longitude: -114.07),
            NavOSSCarPlayCoordinate(latitude: 51.13, longitude: -114.01),
          ],
          instruction: "Continue north",
          maneuverType: "straight",
          roadName: "Stoney Trail"
        ),
      ]
    )

    XCTAssertEqual(
      navOSSCarPlayRouteChoiceDetails([glenmoreRoute, stoneyRoute]),
      ["via Glenmore Trail", "via Stoney Trail"]
    )
  }

  func testCarPlayRouteNamesReadBareHighwayNumbersAsHighways() {
    func step(_ roadName: String, _ distanceMeters: Double) -> NavOSSCarPlayRouteStep {
      NavOSSCarPlayRouteStep(
        distanceMeters: distanceMeters,
        durationSeconds: distanceMeters / 25,
        geometry: [
          NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.08),
          NavOSSCarPlayCoordinate(latitude: 51.13, longitude: -114.01),
        ],
        instruction: "Continue",
        maneuverType: "straight",
        roadName: roadName
      )
    }
    // Toronto to Vancouver: one route mostly on Highway 17, the other on Highway 1.
    let northern = makeNavigationSessionTrip(id: "northern", steps: [step("17", 2_400_000)])
    let southern = makeNavigationSessionTrip(id: "southern", steps: [step("1", 2_600_000)])

    XCTAssertEqual(
      navOSSCarPlayRouteChoiceDetails([northern, southern]),
      ["via Highway 17", "via Highway 1"]
    )
  }

  func testCarPlayRouteNamesMeasureDifferenceWhenRoadsMatch() {
    let fastestRoute = makeNavigationSessionTrip(id: "fastest")
    let longerRoute = NavOSSCarPlayTrip(
      destination: fastestRoute.destination,
      distanceMeters: fastestRoute.distanceMeters + 320,
      durationSeconds: fastestRoute.durationSeconds + 45,
      geometry: fastestRoute.geometry,
      id: "longer",
      steps: fastestRoute.steps
    )

    XCTAssertEqual(
      navOSSCarPlayRouteChoiceDetails([fastestRoute, longerRoute]),
      [nil, "300 m longer"]
    )
  }

  func testCarPlayRouteDifferenceNeverReads1000Metres() {
    let fastestRoute = makeNavigationSessionTrip(id: "fastest")
    func detail(extraMeters: Double) -> String? {
      let longerRoute = NavOSSCarPlayTrip(
        destination: fastestRoute.destination,
        distanceMeters: fastestRoute.distanceMeters + extraMeters,
        durationSeconds: fastestRoute.durationSeconds + 45,
        geometry: fastestRoute.geometry,
        id: "longer",
        steps: fastestRoute.steps
      )
      return navOSSCarPlayRouteChoiceDetails([fastestRoute, longerRoute])[1]
    }

    XCTAssertEqual(detail(extraMeters: 974), "950 m longer")
    XCTAssertEqual(detail(extraMeters: 975), "980 m longer")
    XCTAssertEqual(detail(extraMeters: 999), "1.0 km longer")
    XCTAssertEqual(detail(extraMeters: 1_240), "1.2 km longer")
  }

  func testCarPlayFastestRouteIndexTracksRawDurationNotArrayPosition() {
    let trueFastest = makeNavigationSessionTrip(id: "fastest")
    // Same displayed-minute bucket as `trueFastest` and legitimately recommended first for being
    // shorter, but its raw duration is higher, so it must not be treated as the fastest route.
    let bucketTiedShorter = NavOSSCarPlayTrip(
      destination: trueFastest.destination,
      distanceMeters: trueFastest.distanceMeters - 300,
      durationSeconds: trueFastest.durationSeconds + 20,
      geometry: trueFastest.geometry,
      id: "bucket-tied",
      steps: trueFastest.steps
    )
    let clearlySlower = NavOSSCarPlayTrip(
      destination: trueFastest.destination,
      distanceMeters: trueFastest.distanceMeters + 5_000,
      durationSeconds: trueFastest.durationSeconds + 600,
      geometry: trueFastest.geometry,
      id: "slower",
      steps: trueFastest.steps
    )

    XCTAssertEqual(
      navOSSCarPlayFastestRouteIndex([bucketTiedShorter, trueFastest, clearlySlower]),
      1
    )
    XCTAssertNil(navOSSCarPlayFastestRouteIndex([]))
  }

  func testCarPlayTripsOrderedForDisplayPutsShorterRouteFirstWithinSharedMinute() {
    let quickerRaw = makeNavigationSessionTrip(id: "quicker-raw")
    let quickerRawByDistance = NavOSSCarPlayTrip(
      destination: quickerRaw.destination,
      distanceMeters: 9_200,
      durationSeconds: 595,
      geometry: quickerRaw.geometry,
      id: "quicker-raw",
      steps: quickerRaw.steps
    )
    let shorterDistance = NavOSSCarPlayTrip(
      destination: quickerRaw.destination,
      distanceMeters: 8_100,
      durationSeconds: 605,
      geometry: quickerRaw.geometry,
      id: "shorter-distance",
      steps: quickerRaw.steps
    )

    // Both routes round to the same displayed minute (595s and 605s both round to 10 minutes);
    // the shorter-distance route must present first even though it is listed second and has a
    // higher raw duration.
    XCTAssertEqual(
      navOSSCarPlayTripsOrderedForDisplay([quickerRawByDistance, shorterDistance]).map(\.id),
      ["shorter-distance", "quicker-raw"]
    )
  }

  func testCarPlayTripsOrderedForDisplayKeepsFasterMinuteRouteFirstWhenListedSecond() {
    let base = makeNavigationSessionTrip(id: "base")
    let slowerMinute = NavOSSCarPlayTrip(
      destination: base.destination,
      distanceMeters: 5_000,
      durationSeconds: 650,
      geometry: base.geometry,
      id: "slower-minute",
      steps: base.steps
    )
    let fasterMinute = NavOSSCarPlayTrip(
      destination: base.destination,
      distanceMeters: 20_000,
      durationSeconds: 550,
      geometry: base.geometry,
      id: "faster-minute",
      steps: base.steps
    )

    // 550s rounds to 9 minutes and 650s rounds to 11 minutes, so the faster-minute route must
    // present first even though it is listed second and covers a much longer distance.
    XCTAssertEqual(
      navOSSCarPlayTripsOrderedForDisplay([slowerMinute, fasterMinute]).map(\.id),
      ["faster-minute", "slower-minute"]
    )
  }

  func testCarPlayRouteChoiceDetailsUseTrueFastestBaselineRegardlessOfPosition() {
    let trueFastest = makeNavigationSessionTrip(id: "fastest")
    let bucketTiedShorter = NavOSSCarPlayTrip(
      destination: trueFastest.destination,
      distanceMeters: trueFastest.distanceMeters - 300,
      durationSeconds: trueFastest.durationSeconds + 20,
      geometry: trueFastest.geometry,
      id: "bucket-tied",
      steps: trueFastest.steps
    )

    // Before the fix, the delta was measured against `routes.first` (array position 0), which
    // described the true fastest route (at index 1 here) as "longer" than the route it is
    // actually faster than.
    XCTAssertEqual(
      navOSSCarPlayRouteChoiceDetails([bucketTiedShorter, trueFastest]),
      ["Similar route", nil]
    )
  }

  func testCarPlayTripStorePublishesValidatedLifecycle() {
    let notifications = NotificationCenter()
    let store = NavOSSCarPlayTripStore(notificationCenter: notifications)
    var changeCount = 0
    var navigationEndCount = 0
    let token = notifications.addObserver(
      forName: .navOSSCarPlayStateDidChange,
      object: store,
      queue: nil
    ) { _ in
      changeCount += 1
    }
    let endToken = notifications.addObserver(
      forName: .navOSSCarPlayNavigationDidEnd,
      object: store,
      queue: nil
    ) { _ in
      navigationEndCount += 1
    }
    defer {
      notifications.removeObserver(token)
      notifications.removeObserver(endToken)
    }

    let destination = NavOSSCarPlayDestination(
      id: "airport",
      label: "2000 Airport Road NE",
      latitude: 51.13157,
      longitude: -114.01055,
      name: "Calgary International Airport"
    )
    let geometry = [
      NavOSSCarPlayCoordinate(latitude: 51.0447, longitude: -114.0719),
      NavOSSCarPlayCoordinate(latitude: 51.13157, longitude: -114.01055),
    ]
    let trip = NavOSSCarPlayTrip(
      destination: destination,
      distanceMeters: 19_700,
      durationSeconds: 1_200,
      geometry: geometry,
      id: "route-1",
      steps: [
        NavOSSCarPlayRouteStep(
          distanceMeters: 19_700,
          durationSeconds: 1_200,
          geometry: geometry,
          instruction: "Continue to the airport",
          maneuverType: "continue",
          roadName: "Airport Trail NE"
        )
      ]
    )
    let guidance = NavOSSCarPlayGuidance(
      distanceToManeuverMeters: 350,
      durationToManeuverSeconds: 45,
      instruction: "Turn right",
      maneuverType: "right",
      phase: .navigating,
      remainingDistanceMeters: 12_500,
      remainingDurationSeconds: 780,
      roadName: "Airport Trail NE",
      stepIndex: 0
    )

    store.setConnected(true)
    store.publishTrip(trip)
    store.publishGuidance(guidance)

    XCTAssertEqual(
      store.snapshot(),
      NavOSSCarPlayState(
        connected: true,
        guidance: guidance,
        trip: trip
      ))
    XCTAssertEqual(changeCount, 3)

    store.endTripFromCarPlay()
    XCTAssertEqual(
      store.snapshot(),
      NavOSSCarPlayState(connected: true, guidance: nil, trip: nil)
    )
    XCTAssertEqual(changeCount, 4)
    XCTAssertEqual(navigationEndCount, 1)
  }

  func testCarPlayTripStoreRejectsInvalidTripAndGuidance() {
    let store = NavOSSCarPlayTripStore(notificationCenter: NotificationCenter())
    let coordinate = NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.08)
    let invalidTrip = NavOSSCarPlayTrip(
      destination: NavOSSCarPlayDestination(
        id: "",
        label: "Calgary",
        latitude: 51.04,
        longitude: -114.08,
        name: "Invalid"
      ),
      distanceMeters: 0,
      durationSeconds: 0,
      geometry: [coordinate],
      id: "",
      steps: []
    )

    store.publishTrip(invalidTrip)
    store.publishGuidance(
      NavOSSCarPlayGuidance(
        distanceToManeuverMeters: -.infinity,
        durationToManeuverSeconds: 0,
        instruction: "",
        maneuverType: "",
        phase: .navigating,
        remainingDistanceMeters: 0,
        remainingDurationSeconds: 0,
        roadName: "",
        stepIndex: -1
      )
    )

    XCTAssertEqual(
      store.snapshot(),
      NavOSSCarPlayState(connected: false, guidance: nil, trip: nil)
    )
  }

  func testCarPlayDestinationCatalogDeduplicatesAndBoundsRecents() throws {
    let suiteName = "NavOSSNavigationCoreTests.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
    defer { defaults.removePersistentDomain(forName: suiteName) }
    let store = NavOSSCarPlayDestinationStore(defaults: defaults, key: "catalog")

    for index in 0..<14 {
      store.recordRecent(
        NavOSSCarPlayDestination(
          id: "destination-\(index)",
          label: "Calgary",
          latitude: 51.04,
          longitude: -114.08,
          name: "Destination \(index)"
        )
      )
    }
    store.recordRecent(
      NavOSSCarPlayDestination(
        id: "destination-5",
        label: "Calgary",
        latitude: 51.05,
        longitude: -114.07,
        name: "Updated Destination"
      )
    )

    let catalog = store.snapshot()
    XCTAssertEqual(catalog.recents.count, 12)
    XCTAssertEqual(catalog.recents.first?.id, "destination-5")
    XCTAssertEqual(catalog.recents.first?.name, "Updated Destination")
    XCTAssertEqual(catalog.recents.filter { $0.id == "destination-5" }.count, 1)

    let favorite = NavOSSCarPlayDestination(
      id: "favorite",
      label: "Calgary",
      latitude: 51.05,
      longitude: -114.07,
      name: "Favorite"
    )
    store.replaceFavorites([favorite])
    store.setHome(favorite)
    store.clearRecents()

    let clearedCatalog = store.snapshot()
    XCTAssertTrue(clearedCatalog.recents.isEmpty)
    XCTAssertEqual(clearedCatalog.favorites, [favorite])
    XCTAssertEqual(clearedCatalog.home, favorite)
  }

  func testCarPlayDestinationStoreTogglesFavorite() throws {
    let suiteName = "NavOSSNavigationCoreTests.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
    defer { defaults.removePersistentDomain(forName: suiteName) }
    let store = NavOSSCarPlayDestinationStore(defaults: defaults, key: "catalog")
    let favorite = NavOSSCarPlayDestination(
      category: "poi",
      id: "favorite",
      label: "101 9 Avenue SW",
      latitude: 51.04427,
      longitude: -114.06309,
      name: "Calgary Tower"
    )

    XCTAssertFalse(store.isFavorite(id: favorite.id))
    XCTAssertTrue(store.toggleFavorite(favorite))
    XCTAssertTrue(store.isFavorite(id: favorite.id))
    XCTAssertEqual(store.snapshot().searchableDestinations, [favorite])
    XCTAssertEqual(store.snapshot().favorites.first?.category, "poi")
    XCTAssertFalse(store.toggleFavorite(favorite))
    XCTAssertFalse(store.isFavorite(id: favorite.id))
    XCTAssertTrue(store.snapshot().favorites.isEmpty)
  }

  func testCarPlayDestinationStoreRecognizesEquivalentOSMFavoriteIds() throws {
    let suiteName = "NavOSSNavigationCoreTests.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
    defer { defaults.removePersistentDomain(forName: suiteName) }
    let store = NavOSSCarPlayDestinationStore(defaults: defaults, key: "catalog")
    let mapPlace = NavOSSCarPlayDestination(
      id: "map-poi:42",
      label: "101 Test Avenue SW",
      latitude: 51.04427,
      longitude: -114.06309,
      name: "Test Cafe"
    )
    let searchPlace = NavOSSCarPlayDestination(
      id: "nominatim:node:42",
      label: "101 Test Avenue SW",
      latitude: 51.04428,
      longitude: -114.06308,
      name: "Test Cafe"
    )

    XCTAssertTrue(store.toggleFavorite(mapPlace))
    XCTAssertTrue(store.isFavorite(id: searchPlace.id))
    XCTAssertFalse(store.toggleFavorite(searchPlace))
    XCTAssertTrue(store.snapshot().favorites.isEmpty)
  }

  func testCarPlayDestinationStoreClearsAllLocalDestinations() throws {
    let suiteName = "NavOSSNavigationCoreTests.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
    defer { defaults.removePersistentDomain(forName: suiteName) }
    let store = NavOSSCarPlayDestinationStore(defaults: defaults, key: "catalog")
    let destination = NavOSSCarPlayDestination(
      id: "calgary-tower",
      label: "101 9 Avenue SW",
      latitude: 51.04427,
      longitude: -114.06309,
      name: "Calgary Tower"
    )

    store.recordRecent(destination)
    store.replaceFavorites([destination])
    store.setHome(destination)
    store.setWork(destination)
    store.clearDestinations()

    XCTAssertEqual(store.snapshot(), NavOSSCarPlayDestinationCatalog())
  }

  func testProjectsLocationOntoRouteSegment() throws {
    let core = NavigationCore()
    try core.setRoute([
      NavigationCoordinate(latitude: 51.04, longitude: -114.08),
      NavigationCoordinate(latitude: 51.04, longitude: -114.06),
    ])

    // 111 m from the road, the first fix is not a match: the trip is acquiring.
    let unmatched = try core.updateLocation(
      NavigationCoordinate(latitude: 51.041, longitude: -114.07)
    )
    XCTAssertNil(unmatched.matchedCoordinate)
    XCTAssertEqual(unmatched.distanceFromRouteMeters ?? 0, 111.2, accuracy: 0.5)
    XCTAssertEqual(unmatched.routeProgress, 0)

    let snapshot = try core.updateLocation(
      NavigationCoordinate(latitude: 51.0402, longitude: -114.07)
    )
    let matchedCoordinate = try XCTUnwrap(snapshot.matchedCoordinate)

    XCTAssertEqual(snapshot.phase, .tracking)
    XCTAssertEqual(snapshot.rawCoordinate?.latitude, 51.0402)
    XCTAssertEqual(matchedCoordinate.latitude, 51.04, accuracy: 0.000_001)
    XCTAssertEqual(matchedCoordinate.longitude, -114.07, accuracy: 0.000_001)
    XCTAssertEqual(snapshot.distanceFromRouteMeters ?? 0, 22.2, accuracy: 0.5)
    XCTAssertEqual(snapshot.matchedCourseDegrees ?? 0, 90, accuracy: 0.1)
    XCTAssertEqual(snapshot.routeProgress, 0.5, accuracy: 0.001)
  }

  // Route below spans 0.02 degrees of longitude at latitude 51.04 (Calgary), which is
  // 1398.6 m. A 0.00005 degree jitter is therefore ~3.5 m of along-route regression.
  private static let jitterRouteLengthMeters = 1398.6

  func testMatchedProgressTracksBackwardJitterInsideAccuracyBand() throws {
    let core = NavigationCore()
    try core.setRoute([
      NavigationCoordinate(latitude: 51.04, longitude: -114.08),
      NavigationCoordinate(latitude: 51.04, longitude: -114.06),
    ])
    let forward = try core.updateLocation(
      NavigationLocationSample(
        coordinate: NavigationCoordinate(latitude: 51.04, longitude: -114.07),
        courseDegrees: 90,
        horizontalAccuracyMeters: 5
      )
    )
    let jitteredBackward = try core.updateLocation(
      NavigationLocationSample(
        coordinate: NavigationCoordinate(latitude: 51.04, longitude: -114.07005),
        courseDegrees: 90,
        horizontalAccuracyMeters: 5
      )
    )

    // Contract: a regression inside `backwardProgressToleranceMeters` + accuracy (15 + 5 m)
    // is tracked rather than held, so the puck keeps following the vehicle. Holding the
    // previous match here is what stalled the puck at low speed.
    XCTAssertFalse(jitteredBackward.isOffRoute)
    XCTAssertNotEqual(jitteredBackward.matchedCoordinate, forward.matchedCoordinate)

    let regressionMeters =
      (forward.routeProgress - jitteredBackward.routeProgress) * Self.jitterRouteLengthMeters
    XCTAssertEqual(regressionMeters, 3.5, accuracy: 0.5)
    XCTAssertLessThanOrEqual(regressionMeters, 20)
  }

  func testStationaryGPSNoiseDoesNotStallMatchedPosition() throws {
    let core = NavigationCore()
    try core.setRoute([
      NavigationCoordinate(latitude: 51.04, longitude: -114.08),
      NavigationCoordinate(latitude: 51.04, longitude: -114.06),
    ])
    func fix(_ longitude: Double) -> NavigationLocationSample {
      NavigationLocationSample(
        coordinate: NavigationCoordinate(latitude: 51.04, longitude: longitude),
        courseDegrees: nil,
        horizontalAccuracyMeters: 5
      )
    }

    _ = try core.updateLocation(fix(-114.07))
    // One noisy fix lands ~7 m ahead of where the stopped vehicle actually is.
    let ahead = try core.updateLocation(fix(-114.0699))

    // The vehicle is stationary at a light; every later fix reports the true position.
    var settled = ahead
    for _ in 0..<6 {
      settled = try core.updateLocation(fix(-114.07))
    }

    // Regression contract: progress must settle back onto the true position instead of
    // latching to the forward extreme of the noise until the vehicle drives past it.
    XCTAssertFalse(settled.isOffRoute)
    XCTAssertLessThan(settled.routeProgress, ahead.routeProgress)
    XCTAssertNotEqual(settled.matchedCoordinate, ahead.matchedCoordinate)
  }

  func testSustainedBackwardTravelTriggersRerouteWithoutRewindingProgress() throws {
    let core = NavigationCore()
    try core.setRoute([
      NavigationCoordinate(latitude: 51.04, longitude: -114.08),
      NavigationCoordinate(latitude: 51.04, longitude: -114.06),
    ])
    let forward = try core.updateLocation(
      NavigationLocationSample(
        coordinate: NavigationCoordinate(latitude: 51.04, longitude: -114.07),
        courseDegrees: 90,
        horizontalAccuracyMeters: 5
      )
    )

    var reversed = forward
    for longitude in [-114.0705, -114.071, -114.0715] {
      reversed = try core.updateLocation(
        NavigationLocationSample(
          coordinate: NavigationCoordinate(latitude: 51.04, longitude: longitude),
          courseDegrees: 270,
          horizontalAccuracyMeters: 5
        )
      )
    }

    XCTAssertTrue(reversed.isOffRoute)
    XCTAssertNil(reversed.matchedCoordinate)
    XCTAssertEqual(reversed.routeProgress, forward.routeProgress, accuracy: 0.000_001)

    var backwardRecovery = reversed
    for _ in 0..<2 {
      backwardRecovery = try core.updateLocation(
        NavigationLocationSample(
          coordinate: NavigationCoordinate(latitude: 51.04, longitude: -114.07005),
          courseDegrees: 90,
          horizontalAccuracyMeters: 5
        )
      )
    }
    XCTAssertTrue(backwardRecovery.isOffRoute)
    XCTAssertNil(backwardRecovery.matchedCoordinate)
    XCTAssertEqual(backwardRecovery.routeProgress, forward.routeProgress, accuracy: 0.000_001)
  }

  /// Each backward step below `backwardProgressToleranceMeters` is accepted, which lowers the
  /// baseline for the next comparison. Without a non-regressing high-water mark, a vehicle
  /// reversing in small increments unwinds progress without ever becoming off-route: measured
  /// against a real Calgary route, 12 m steps rewound 480 m to zero and never rerouted.
  func testSlowContinuousReverseEventuallyTriggersOffRoute() throws {
    let core = NavigationCore()
    // ~5.6 km due east, long enough to drive out and reverse well inside it.
    try core.setRoute([
      NavigationCoordinate(latitude: 51.04, longitude: -114.12),
      NavigationCoordinate(latitude: 51.04, longitude: -114.04),
    ])
    func fix(_ longitude: Double) throws -> NavigationSnapshot {
      try core.updateLocation(
        NavigationLocationSample(
          coordinate: NavigationCoordinate(latitude: 51.04, longitude: longitude),
          courseDegrees: nil,
          horizontalAccuracyMeters: 5
        )
      )
    }

    // Drive forward.
    var longitude = -114.12
    for _ in 0..<20 {
      longitude += 0.0002
      _ = try fix(longitude)
    }
    XCTAssertFalse(try fix(longitude).isOffRoute)

    // Reverse in ~7 m steps, each individually inside the 15 m + accuracy tolerance.
    var reversed = try fix(longitude)
    for _ in 0..<40 where !reversed.isOffRoute {
      longitude -= 0.0001
      reversed = try fix(longitude)
    }

    XCTAssertTrue(
      reversed.isOffRoute,
      "Sustained small-step reverse must accumulate against the high-water mark and reroute."
    )
  }

  func testSelectsNearestSegmentOnBentRoute() throws {
    let core = NavigationCore()
    try core.setRoute([
      NavigationCoordinate(latitude: 51.04, longitude: -114.08),
      NavigationCoordinate(latitude: 51.05, longitude: -114.08),
      NavigationCoordinate(latitude: 51.05, longitude: -114.06),
    ])

    let snapshot = try core.updateLocation(
      NavigationCoordinate(latitude: 51.0502, longitude: -114.07)
    )
    let matchedCoordinate = try XCTUnwrap(snapshot.matchedCoordinate)

    XCTAssertEqual(matchedCoordinate.latitude, 51.05, accuracy: 0.000_001)
    XCTAssertEqual(matchedCoordinate.longitude, -114.07, accuracy: 0.000_001)
    XCTAssertGreaterThan(snapshot.routeProgress, 0.5)
  }

  func testUsesCourseToChooseDirectionOnParallelRoads() throws {
    let eastboundCore = NavigationCore()
    let westboundCore = NavigationCore()
    let route = [
      NavigationCoordinate(latitude: 51.04, longitude: -114.08),
      NavigationCoordinate(latitude: 51.04, longitude: -114.06),
      NavigationCoordinate(latitude: 51.0402, longitude: -114.06),
      NavigationCoordinate(latitude: 51.0402, longitude: -114.08),
    ]
    try eastboundCore.setRoute(route)
    try westboundCore.setRoute(route)
    let coordinate = NavigationCoordinate(latitude: 51.0401, longitude: -114.07)

    let eastboundSnapshot = try eastboundCore.updateLocation(
      NavigationLocationSample(
        coordinate: coordinate,
        courseDegrees: 90,
        horizontalAccuracyMeters: 5
      )
    )
    let westboundSnapshot = try westboundCore.updateLocation(
      NavigationLocationSample(
        coordinate: coordinate,
        courseDegrees: 270,
        horizontalAccuracyMeters: 5
      )
    )

    XCTAssertLessThan(eastboundSnapshot.routeProgress, 0.5)
    XCTAssertGreaterThan(westboundSnapshot.routeProgress, 0.5)
  }

  func testKeepsProgressNearPreviousLegAtRevisitedCoordinate() throws {
    let core = NavigationCore()
    try core.setRoute([
      NavigationCoordinate(latitude: 51.04, longitude: -114.08),
      NavigationCoordinate(latitude: 51.04, longitude: -114.06),
      NavigationCoordinate(latitude: 51.05, longitude: -114.06),
      NavigationCoordinate(latitude: 51.05, longitude: -114.08),
      NavigationCoordinate(latitude: 51.04, longitude: -114.08),
      NavigationCoordinate(latitude: 51.03, longitude: -114.08),
    ])

    _ = try core.updateLocation(
      NavigationCoordinate(latitude: 51.035, longitude: -114.08)
    )
    let snapshot = try core.updateLocation(
      NavigationCoordinate(latitude: 51.04, longitude: -114.08)
    )

    XCTAssertGreaterThan(snapshot.routeProgress, 0.75)
  }

  func testConfirmsAndRecoversFromOffRouteWithHysteresis() throws {
    let core = NavigationCore()
    try core.setRoute([
      NavigationCoordinate(latitude: 51.04, longitude: -114.08),
      NavigationCoordinate(latitude: 51.04, longitude: -114.06),
    ])
    let onRouteSample = NavigationLocationSample(
      coordinate: NavigationCoordinate(latitude: 51.04, longitude: -114.07),
      horizontalAccuracyMeters: 5
    )
    let offRouteSample = NavigationLocationSample(
      coordinate: NavigationCoordinate(latitude: 51.041, longitude: -114.07),
      horizontalAccuracyMeters: 5
    )

    _ = try core.updateLocation(onRouteSample)
    let firstDeparture = try core.updateLocation(offRouteSample)
    let secondDeparture = try core.updateLocation(offRouteSample)
    let confirmedDeparture = try core.updateLocation(offRouteSample)

    XCTAssertFalse(firstDeparture.isOffRoute)
    XCTAssertFalse(secondDeparture.isOffRoute)
    XCTAssertNotNil(secondDeparture.matchedCoordinate)
    XCTAssertEqual(secondDeparture.matchedCourseDegrees ?? 0, 90, accuracy: 0.1)
    XCTAssertTrue(confirmedDeparture.isOffRoute)
    XCTAssertNil(confirmedDeparture.matchedCoordinate)
    XCTAssertNil(confirmedDeparture.matchedCourseDegrees)

    let firstRecovery = try core.updateLocation(onRouteSample)
    let confirmedRecovery = try core.updateLocation(onRouteSample)

    XCTAssertTrue(firstRecovery.isOffRoute)
    XCTAssertNil(firstRecovery.matchedCoordinate)
    XCTAssertFalse(confirmedRecovery.isOffRoute)
    XCTAssertNotNil(confirmedRecovery.matchedCoordinate)
  }

  func testHorizontalAccuracyPreventsFalseOffRouteConfirmation() throws {
    let core = NavigationCore()
    try core.setRoute([
      NavigationCoordinate(latitude: 51.04, longitude: -114.08),
      NavigationCoordinate(latitude: 51.04, longitude: -114.06),
    ])
    let uncertainSample = NavigationLocationSample(
      coordinate: NavigationCoordinate(latitude: 51.041, longitude: -114.07),
      horizontalAccuracyMeters: 100
    )

    // Matched on the route first: before a first match a 100 m fix cannot place the vehicle.
    var snapshot = try core.updateLocation(
      NavigationLocationSample(
        coordinate: NavigationCoordinate(latitude: 51.04, longitude: -114.075),
        horizontalAccuracyMeters: 5
      )
    )
    snapshot = try core.updateLocation(uncertainSample)
    snapshot = try core.updateLocation(uncertainSample)
    snapshot = try core.updateLocation(uncertainSample)

    XCTAssertFalse(snapshot.isOffRoute)
    XCTAssertNotNil(snapshot.matchedCoordinate)
    XCTAssertEqual(snapshot.horizontalAccuracyMeters, 100)
  }

  func testPoorHorizontalAccuracyCannotConfirmRecovery() throws {
    let core = NavigationCore()
    try core.setRoute([
      NavigationCoordinate(latitude: 51.04, longitude: -114.08),
      NavigationCoordinate(latitude: 51.04, longitude: -114.06),
    ])
    let offRouteSample = NavigationLocationSample(
      coordinate: NavigationCoordinate(latitude: 51.041, longitude: -114.07),
      horizontalAccuracyMeters: 5
    )
    let uncertainOnRouteSample = NavigationLocationSample(
      coordinate: NavigationCoordinate(latitude: 51.04, longitude: -114.07),
      horizontalAccuracyMeters: 100
    )

    // Matched on the route first: before a first match, standing off the road is not leaving it.
    _ = try core.updateLocation(
      NavigationLocationSample(
        coordinate: NavigationCoordinate(latitude: 51.04, longitude: -114.075),
        horizontalAccuracyMeters: 5
      )
    )
    _ = try core.updateLocation(offRouteSample)
    _ = try core.updateLocation(offRouteSample)
    _ = try core.updateLocation(offRouteSample)
    _ = try core.updateLocation(uncertainOnRouteSample)
    let snapshot = try core.updateLocation(uncertainOnRouteSample)

    XCTAssertTrue(snapshot.isOffRoute)
    XCTAssertNil(snapshot.matchedCoordinate)
  }

  func testConfirmsArrivalAfterTwoAccurateEndpointSamples() throws {
    let core = NavigationCore()
    try core.setRoute([
      NavigationCoordinate(latitude: 51.04, longitude: -114.08),
      NavigationCoordinate(latitude: 51.05, longitude: -114.08),
    ])
    let arrivalSample = NavigationLocationSample(
      coordinate: NavigationCoordinate(latitude: 51.04995, longitude: -114.08),
      horizontalAccuracyMeters: 5
    )

    let firstSample = try core.updateLocation(arrivalSample)
    let confirmedArrival = try core.updateLocation(arrivalSample)

    XCTAssertEqual(firstSample.phase, .tracking)
    XCTAssertEqual(confirmedArrival.phase, .arrived)
    XCTAssertFalse(confirmedArrival.isOffRoute)
    XCTAssertEqual(confirmedArrival.routeProgress, 1)
  }

  func testDoesNotArriveWithPoorAccuracy() throws {
    let core = NavigationCore()
    try core.setRoute([
      NavigationCoordinate(latitude: 51.04, longitude: -114.08),
      NavigationCoordinate(latitude: 51.05, longitude: -114.08),
    ])
    let uncertainEndpointSample = NavigationLocationSample(
      coordinate: NavigationCoordinate(latitude: 51.05, longitude: -114.08),
      horizontalAccuracyMeters: 50
    )

    _ = try core.updateLocation(uncertainEndpointSample)
    let snapshot = try core.updateLocation(uncertainEndpointSample)

    XCTAssertEqual(snapshot.phase, .tracking)
  }

  func testDoesNotArriveWhenRoutePassesDestinationEarly() throws {
    let core = NavigationCore()
    try core.setRoute([
      NavigationCoordinate(latitude: 51.0599, longitude: -114.08),
      NavigationCoordinate(latitude: 51.04, longitude: -114.08),
      NavigationCoordinate(latitude: 51.04, longitude: -114.06),
      NavigationCoordinate(latitude: 51.06, longitude: -114.08),
    ])
    let earlyDestinationSample = NavigationLocationSample(
      coordinate: NavigationCoordinate(latitude: 51.0599, longitude: -114.08),
      horizontalAccuracyMeters: 5
    )

    _ = try core.updateLocation(earlyDestinationSample)
    let snapshot = try core.updateLocation(earlyDestinationSample)

    XCTAssertEqual(snapshot.phase, .tracking)
    XCTAssertLessThan(snapshot.routeProgress, 0.1)
  }

  func testArrivalRemainsStickyUntilRouteChanges() throws {
    let core = NavigationCore()
    try core.setRoute([
      NavigationCoordinate(latitude: 51.04, longitude: -114.08),
      NavigationCoordinate(latitude: 51.05, longitude: -114.08),
    ])
    let arrivalSample = NavigationLocationSample(
      coordinate: NavigationCoordinate(latitude: 51.05, longitude: -114.08),
      horizontalAccuracyMeters: 5
    )
    _ = try core.updateLocation(arrivalSample)
    _ = try core.updateLocation(arrivalSample)

    let snapshot = try core.updateLocation(
      NavigationLocationSample(
        coordinate: NavigationCoordinate(latitude: 51.04, longitude: -114.06),
        horizontalAccuracyMeters: 5
      )
    )

    XCTAssertEqual(snapshot.phase, .arrived)
    XCTAssertFalse(snapshot.isOffRoute)
    XCTAssertEqual(snapshot.routeProgress, 1)
  }

  func testRejectsInvalidRoutesAndLocations() throws {
    let core = NavigationCore()

    XCTAssertThrowsError(
      try core.setRoute([NavigationCoordinate(latitude: 51.04, longitude: -114.08)])
    ) { error in
      XCTAssertEqual(error as? NavigationCoreError, .invalidRoute)
    }

    try core.setRoute([
      NavigationCoordinate(latitude: 51.04, longitude: -114.08),
      NavigationCoordinate(latitude: 51.05, longitude: -114.08),
    ])
    XCTAssertThrowsError(
      try core.updateLocation(NavigationCoordinate(latitude: 95, longitude: -114.08))
    ) { error in
      XCTAssertEqual(error as? NavigationCoreError, .invalidCoordinate)
    }
    XCTAssertThrowsError(
      try core.updateLocation(
        NavigationLocationSample(
          coordinate: NavigationCoordinate(latitude: 51.04, longitude: -114.08),
          courseDegrees: 360,
          horizontalAccuracyMeters: 5
        )
      )
    ) { error in
      XCTAssertEqual(error as? NavigationCoreError, .invalidCoordinate)
    }
  }

  func testClearingRouteReturnsIdleSnapshot() throws {
    let core = NavigationCore()
    let initialVersion = core.currentSnapshot().routeVersion
    try core.setRoute([
      NavigationCoordinate(latitude: 51.04, longitude: -114.08),
      NavigationCoordinate(latitude: 51.05, longitude: -114.08),
    ])

    let snapshot = core.clearRoute()

    XCTAssertEqual(snapshot.phase, .idle)
    XCTAssertNil(snapshot.matchedCoordinate)
    XCTAssertGreaterThan(snapshot.routeVersion, initialVersion)
  }

  private func localDistanceMeters(
    from apex: NavOSSCarPlayCoordinate,
    to coordinate: NavOSSCarPlayCoordinate
  ) -> Double {
    let latitudeScale = 111_320.0
    let longitudeScale = latitudeScale * cos(apex.latitude * .pi / 180)
    return hypot(
      (coordinate.longitude - apex.longitude) * longitudeScale,
      (coordinate.latitude - apex.latitude) * latitudeScale
    )
  }

  private func localBearingDegrees(
    from apex: NavOSSCarPlayCoordinate,
    to coordinate: NavOSSCarPlayCoordinate
  ) -> Double {
    let latitudeScale = 111_320.0
    let longitudeScale = latitudeScale * cos(apex.latitude * .pi / 180)
    let degrees = atan2(
      (coordinate.longitude - apex.longitude) * longitudeScale,
      (coordinate.latitude - apex.latitude) * latitudeScale
    ) * 180 / .pi
    return degrees >= 0 ? degrees : degrees + 360
  }

  private func clockwiseDifference(from start: Double, to end: Double) -> Double {
    (end - start + 360).truncatingRemainder(dividingBy: 360)
  }

  private func angularDifference(from first: Double, to second: Double) -> Double {
    abs((first - second + 540).truncatingRemainder(dividingBy: 360) - 180)
  }

  private func makeGuidance(distance: Double, duration: Double) -> NavOSSCarPlayGuidance {
    NavOSSCarPlayGuidance(
      distanceToManeuverMeters: distance,
      durationToManeuverSeconds: duration,
      instruction: "Turn right",
      maneuverType: "right",
      phase: .navigating,
      remainingDistanceMeters: distance + 1_000,
      remainingDurationSeconds: duration + 100,
      roadName: "Airport Trail NE",
      stepIndex: 0
    )
  }

  private func makeNavigationSessionTrip(
    id: String = "route-1",
    currentSpokenInstruction: String? = nil,
    nextSpokenInstruction: String? = nil,
    geometry: [NavOSSCarPlayCoordinate]? = nil,
    steps: [NavOSSCarPlayRouteStep]? = nil,
    waypoints: [NavOSSCarPlayDestination]? = nil
  ) -> NavOSSCarPlayTrip {
    NavOSSCarPlayTrip(
      destination: NavOSSCarPlayDestination(
        id: "airport",
        label: "2000 Airport Road NE",
        latitude: 51.13,
        longitude: -114.01,
        name: "Calgary International Airport"
      ),
      distanceMeters: 2_000,
      durationSeconds: 180,
      geometry: geometry ?? [
        NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.08),
        NavOSSCarPlayCoordinate(latitude: 51.05, longitude: -114.07),
        NavOSSCarPlayCoordinate(latitude: 51.13, longitude: -114.01),
      ],
      id: id,
      steps: steps ?? [
        NavOSSCarPlayRouteStep(
          distanceMeters: 500,
          durationSeconds: 60,
          geometry: [
            NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.08),
            NavOSSCarPlayCoordinate(latitude: 51.05, longitude: -114.07),
          ],
          instruction: "Head north",
          maneuverType: "depart",
          roadName: "Centre Street",
          spokenInstruction: currentSpokenInstruction
        ),
        NavOSSCarPlayRouteStep(
          distanceMeters: 1_500,
          durationSeconds: 120,
          geometry: [
            NavOSSCarPlayCoordinate(latitude: 51.05, longitude: -114.07),
            NavOSSCarPlayCoordinate(latitude: 51.13, longitude: -114.01),
          ],
          instruction: "Turn right",
          maneuverType: "right",
          roadName: "Airport Trail NE",
          spokenInstruction: nextSpokenInstruction
        ),
      ],
      waypoints: waypoints
    )
  }

  // MARK: - Remaining-route splice on out-and-back routes

  /// Issue #13. On an out-and-back, a puck on the return leg can project marginally closer to the
  /// parallel outbound leg, so an unbounded nearest-segment search splices behind the driver and
  /// the "remaining" route resurrects road already travelled.
  func testRemainingRouteDoesNotResurrectTravelledLegOnOutAndBack() {
    let outboundEnd = NavOSSCarPlayCoordinate(latitude: 51.0400, longitude: -114.06)
    let geometry = [
      NavOSSCarPlayCoordinate(latitude: 51.0400, longitude: -114.08),
      outboundEnd,
      NavOSSCarPlayCoordinate(latitude: 51.04003, longitude: -114.06),
      NavOSSCarPlayCoordinate(latitude: 51.04003, longitude: -114.08),
    ]
    // On the return leg, biased 0.5 m south so it sits nearer the travelled outbound leg.
    let puck = NavOSSCarPlayCoordinate(latitude: 51.040005, longitude: -114.07)

    let remaining = navOSSRemainingRouteGeometry(
      geometry,
      routeProgress: 0.80,
      matchedCoordinate: puck
    )

    XCTAssertFalse(
      remaining.contains(outboundEnd),
      "the outbound leg the driver already covered must not reappear as remaining route"
    )
  }

  /// Bounds the constant from above. This geometry is analytic, not measured: the competing
  /// outbound projection sits roughly 310 m behind progress, so the shipped 250 m bound rejects it
  /// while loosening to 400 m resurrects `outboundEnd`.
  func testRemainingRouteLookbackStaysBelowTheOppositeCarriagewayProjection() {
    let outboundEnd = NavOSSCarPlayCoordinate(latitude: 51.0400, longitude: -114.076)
    let geometry = [
      NavOSSCarPlayCoordinate(latitude: 51.0400, longitude: -114.080),
      outboundEnd,
      NavOSSCarPlayCoordinate(latitude: 51.04003, longitude: -114.076),
      NavOSSCarPlayCoordinate(latitude: 51.04003, longitude: -114.080),
    ]
    let puck = NavOSSCarPlayCoordinate(latitude: 51.040005, longitude: -114.078)

    let remaining = navOSSRemainingRouteGeometry(
      geometry,
      routeProgress: 0.80,
      matchedCoordinate: puck
    )

    XCTAssertFalse(
      remaining.contains(outboundEnd),
      "loosening the lookback past the measured safe band resurrects this outbound leg"
    )
  }

  // MARK: - CarPlay Dashboard shortcuts

  /// The reported defect: pressing Go or Voice from the Dashboard did nothing when the main
  /// CarPlay scene did not exist yet. The press must survive until a scene can run it.
  func testDashboardActionSurvivesUntilSceneIsReady() {
    var queue = NavOSSCarPlayDashboardActionQueue()
    XCTAssertNil(queue.take(isReady: true), "nothing staged yet")

    queue.stage(.go, identifier: UUID())

    XCTAssertEqual(queue.pending, .go, "the press is held while no scene can run it")
    XCTAssertEqual(queue.take(isReady: true), .go, "the scene runs it once it is ready")
  }

  func testDashboardVoiceActionIsDeliveredIndependently() {
    var queue = NavOSSCarPlayDashboardActionQueue()
    queue.stage(.voice, identifier: UUID())
    XCTAssertEqual(queue.take(isReady: true), .voice)
  }

  /// A drained action must not run again. UIKit can deliver the same activity to `didConnect`,
  /// `sceneDidBecomeActive`, and `continue` around one cold start.
  func testRepeatedDeliveryOfTheSamePressRunsOnce() {
    var queue = NavOSSCarPlayDashboardActionQueue()
    let identifier = UUID()

    queue.stage(.go, identifier: identifier)
    XCTAssertEqual(queue.take(isReady: true), .go)

    queue.stage(.go, identifier: identifier)

    XCTAssertNil(queue.pending, "redelivery of a handled press stages nothing")
    XCTAssertNil(queue.take(isReady: true), "one press performs one action")
  }

  func testDistinctPressesEachRun() {
    var queue = NavOSSCarPlayDashboardActionQueue()
    queue.stage(.go, identifier: UUID())
    XCTAssertEqual(queue.take(isReady: true), .go)
    queue.stage(.voice, identifier: UUID())
    XCTAssertEqual(queue.take(isReady: true), .voice, "a genuine second press still runs")
  }

  /// Scene activation can fail. A dropped press must not surface later against an unrelated
  /// activation.
  func testFailedActivationDiscardsThePress() {
    var queue = NavOSSCarPlayDashboardActionQueue()
    let identifier = UUID()
    queue.stage(.go, identifier: identifier)

    queue.clear(identifier)

    XCTAssertNil(queue.pending)
    XCTAssertNil(queue.take(isReady: true))
  }

  func testClearingAnUnrelatedIdentifierKeepsThePress() {
    var queue = NavOSSCarPlayDashboardActionQueue()
    queue.stage(.voice, identifier: UUID())

    queue.clear(UUID())

    XCTAssertEqual(queue.take(isReady: true), .voice, "an unrelated failure must not cancel a live press")
  }

  func testLatestPressWins() {
    var queue = NavOSSCarPlayDashboardActionQueue()
    queue.stage(.go, identifier: UUID())
    queue.stage(.voice, identifier: UUID())
    XCTAssertEqual(queue.take(isReady: true), .voice)
    XCTAssertNil(queue.take(isReady: true), "the superseded press does not run afterwards")
  }

  func testReplaySuppressionDoesNotGrowWithoutBound() {
    var queue = NavOSSCarPlayDashboardActionQueue()
    for _ in 0..<200 {
      queue.stage(.go, identifier: UUID())
      XCTAssertEqual(queue.take(isReady: true), .go)
    }
    let identifier = UUID()
    queue.stage(.voice, identifier: identifier)
    XCTAssertEqual(queue.take(isReady: true), .voice, "history stays bounded and still admits new presses")
  }

  /// The ordering that makes the fix work: a press must not be consumed while nothing can run it.
  /// Consuming early is exactly the reported defect, because the press is then gone by the time a
  /// CarPlay scene connects.
  func testPressIsNotConsumedWhileNoSceneCanRunIt() {
    var queue = NavOSSCarPlayDashboardActionQueue()
    queue.stage(.go, identifier: UUID())

    XCTAssertNil(queue.take(isReady: false), "nothing runs before a scene is ready")
    XCTAssertEqual(queue.pending, .go, "and the press is still waiting, not discarded")

    XCTAssertEqual(queue.take(isReady: true), .go, "it runs on the first ready callback")
  }

  func testRepeatedNotReadyDrainsPreserveThePress() {
    var queue = NavOSSCarPlayDashboardActionQueue()
    queue.stage(.voice, identifier: UUID())

    for _ in 0..<5 {
      XCTAssertNil(queue.take(isReady: false))
    }

    XCTAssertEqual(queue.take(isReady: true), .voice, "repeated early callbacks do not erode it")
  }

  func testNotReadyDrainDoesNotMarkThePressHandled() {
    var queue = NavOSSCarPlayDashboardActionQueue()
    let identifier = UUID()
    queue.stage(.go, identifier: identifier)
    _ = queue.take(isReady: false)

    // Re-staging the same identifier must still work: the press was never handled.
    queue.stage(.go, identifier: identifier)

    XCTAssertEqual(queue.take(isReady: true), .go)
  }

  func testActivityTypeIsStable() {
    XCTAssertEqual(
      NavOSSCarPlayDashboardAction.activityType,
      "org.navoss.mobile.carplay-dashboard-action"
    )
    XCTAssertEqual(NavOSSCarPlayDashboardAction(rawValue: "go"), .go)
    XCTAssertEqual(NavOSSCarPlayDashboardAction(rawValue: "voice"), .voice)
    XCTAssertNil(NavOSSCarPlayDashboardAction(rawValue: "unknown"))
  }
}
