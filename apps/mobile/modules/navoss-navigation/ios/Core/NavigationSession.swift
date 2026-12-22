import Foundation

enum NavigationSessionError: Error, Equatable {
  case noActiveTrip
}

struct NavigationSessionUpdate: Equatable, Sendable {
  let guidance: NavOSSCarPlayGuidance?
  let roadContext: NavigationRoadContext
  let snapshot: NavigationSnapshot
  let trip: NavOSSCarPlayTrip?
  /// Whether, from when, how fast and how far the CarPlay map may carry the vehicle on past this
  /// update's matched position (`NavOSSCarPlayRunOn`); nil when it must not.
  var carPlayRunOn: NavOSSCarPlayRunOn? = nil
  /// What the published position is (`NavOSSCarPlayPositionSource`).
  let carPlaySource: NavOSSCarPlayPositionSource

  /// The same update without its guidance or road context: what a restored trip presents until
  /// it is matched again, and a trip whose departure has outlasted the route's guidance
  /// (`NavigationSnapshot.withdrawsRouteGuidance`), instead of the maneuver, distances, lanes,
  /// road, speed limit and estimate derived from the route.
  func withoutGuidance() -> NavigationSessionUpdate {
    NavigationSessionUpdate(
      guidance: nil, roadContext: .unknown, snapshot: snapshot, trip: trip,
      carPlayRunOn: carPlayRunOn, carPlaySource: carPlaySource)
  }
}

final class NavigationSession {
  private let core: NavigationCore
  private var stepGeometry: NavigationStepGeometry?
  private(set) var trip: NavOSSCarPlayTrip?

  init(core: NavigationCore = NavigationCore()) {
    self.core = core
  }

  /// What resuming the active trip later needs. See `NavigationCore.resumeContext`.
  var resumeContext: NavigationResumeContext? {
    trip == nil ? nil : core.resumeContext
  }

  /// Length of the active route geometry in metres.
  var routeLengthMeters: Double? {
    core.routeLengthMeters
  }

  /// Whether a fix has been matched on the active route. See `NavigationCore.hasMatchedRoute`.
  var hasMatchedRoute: Bool {
    core.hasMatchedRoute
  }

  func currentUpdate() -> NavigationSessionUpdate {
    update(for: core.currentSnapshot())
  }

  /// Starts guiding `trip`. `resume` is how a trip restored after a relaunch carries on; `nil`
  /// starts a new trip, whose first fix is placed on the route from nothing.
  @discardableResult
  func start(
    _ trip: NavOSSCarPlayTrip,
    resume: NavigationResumePoint? = nil
  ) throws -> NavigationSessionUpdate {
    guard trip.isValid else {
      throw NavigationCoreError.invalidRoute
    }
    let snapshot = try core.setRoute(
      trip.geometry.map {
        NavigationCoordinate(latitude: $0.latitude, longitude: $0.longitude)
      },
      resume: resume
    )
    self.trip = trip
    stepGeometry = NavigationStepGeometry(trip: trip)
    return update(for: snapshot)
  }

  @discardableResult
  func clear() -> NavigationSessionUpdate {
    trip = nil
    stepGeometry = nil
    return NavigationSessionUpdate(
      guidance: nil,
      roadContext: .unknown,
      snapshot: core.clearRoute(),
      trip: nil,
      carPlaySource: .held(capturedAt: nil)
    )
  }

  /// The latest fix applied to the current route (see `NavigationCore.lastAppliedFix`).
  var lastAppliedFix: NavigationLocationSample? { core.lastAppliedFix }

  @discardableResult
  func updateLocation(_ sample: NavigationLocationSample) throws -> NavigationSessionUpdate {
    guard trip != nil else {
      throw NavigationSessionError.noActiveTrip
    }
    return update(for: try core.updateLocation(sample))
  }

  /// Extrapolates through a gap in fixes; `nil` when the core declines (see
  /// `NavigationCore.deadReckon`).
  ///
  /// Extrapolation stops `deadReckoningManeuverMarginMeters` before the next maneuver after the
  /// last real fix: a driver who loses GPS approaching a turn may slow, stop or miss it, so
  /// guidance must not move on to later maneuvers until a fix confirms the turn.
  func deadReckon(at timestamp: TimeInterval) -> NavigationSessionUpdate? {
    guard trip != nil, let stepGeometry, let fixAlong = core.fixAlongMeters else {
      return nil
    }
    let maneuverCap = stepGeometry.nextStepStart(after: fixAlong).map {
      $0 - Self.deadReckoningManeuverMarginMeters
    }
    guard let snapshot = core.deadReckon(at: timestamp, maximumAlongMeters: maneuverCap) else {
      return nil
    }
    return update(for: snapshot)
  }

  static let deadReckoningManeuverMarginMeters = 15.0

  /// See `NavigationCore.rejoinBaseAlongMeters(near:)`.
  func rejoinBaseAlongMeters(near coordinate: NavigationCoordinate) -> Double? {
    core.rejoinBaseAlongMeters(near: coordinate)
  }

  /// The on-route point `alongMeters` from the active route's origin.
  func routePoint(alongMeters: Double) -> NavigationCoordinate? {
    core.routePoint(alongMeters: alongMeters)
  }

  /// See `NavigationCore.forgetPassConfirmation()`.
  func forgetPassConfirmation() {
    core.forgetPassConfirmation()
  }

  /// See `NavigationCore.acceptedLatestFix`.
  var acceptedLatestFix: Bool { core.acceptedLatestFix }

  /// See `NavigationCore.distances(from:)`.
  func distances(
    from coordinate: NavigationCoordinate
  ) -> (routeMeters: Double, destinationMeters: Double)? {
    trip == nil ? nil : core.distances(from: coordinate)
  }

  private func update(for snapshot: NavigationSnapshot) -> NavigationSessionUpdate {
    guard let trip, let stepGeometry else {
      return NavigationSessionUpdate(
        guidance: nil,
        roadContext: .unknown,
        snapshot: snapshot,
        trip: nil,
        carPlaySource: .held(capturedAt: nil)
      )
    }
    let guidance = navigationGuidance(trip: trip, stepGeometry: stepGeometry, snapshot: snapshot)
    return NavigationSessionUpdate(
      guidance: guidance,
      roadContext: navigationRoadContext(trip: trip, guidance: guidance, snapshot: snapshot),
      snapshot: snapshot,
      trip: trip,
      carPlayRunOn: carPlayRunOn(for: snapshot, stepGeometry: stepGeometry),
      carPlaySource: carPlaySource(for: snapshot)
    )
  }

  /// Arrival; a fix with its capture time; otherwise held (a rejected fix's held position, a
  /// dead-reckoned one, or a fix whose capture time is unknown, which never counts as fresh).
  private func carPlaySource(for snapshot: NavigationSnapshot) -> NavOSSCarPlayPositionSource {
    if snapshot.phase == .arrived { return .arrival }
    let capturedAt = snapshot.fixTimestamp
    let held = snapshot.matchedCoordinate != nil
      && (snapshot.isDeadReckoning || !core.acceptedLatestFix)
    guard !held, let capturedAt, capturedAt.isFinite else { return .held(capturedAt: capturedAt) }
    return .fix(capturedAt: capturedAt)
  }

  /// The CarPlay map may carry the vehicle on only from the real fix behind this update, with its
  /// capture time: never from a held or rejected fix, a dead-reckoned update, or a fix without a
  /// time or a believable speed.
  /// - On the route, from a fix the matcher accepted, with the speed the core kept for it, and no
  ///   further than this session's own dead reckoning would go: `deadReckoningManeuverMarginMeters`
  ///   short of the next maneuver after the fix, and short of arrival.
  /// - Off the route, see `offRouteCarPlayRunOn`.
  private func carPlayRunOn(
    for snapshot: NavigationSnapshot,
    stepGeometry: NavigationStepGeometry
  ) -> NavOSSCarPlayRunOn? {
    guard snapshot.phase == .tracking, !snapshot.isDeadReckoning,
      let timestamp = snapshot.fixTimestamp, timestamp.isFinite
    else { return nil }
    if snapshot.isOffRoute {
      return offRouteCarPlayRunOn(for: snapshot, fixTimestamp: timestamp)
    }
    guard snapshot.matchedCoordinate != nil, core.acceptedLatestFix,
      // The speed the core itself kept for this accepted fix: none for a bad reading.
      let speed = core.anchorSpeed, speed.isFinite, speed >= 0,
      let length = core.routeLengthMeters, length > 0, let fixAlong = core.fixAlongMeters
    else { return nil }
    var limit = navigationPredictionLimitMeters(routeLengthMeters: length)
    if let maneuver = stepGeometry.nextStepStart(after: fixAlong) {
      limit = min(limit, maneuver - Self.deadReckoningManeuverMarginMeters)
    }
    return NavOSSCarPlayRunOn(
      fixTimestamp: timestamp,
      speedMetersPerSecond: speed,
      limitProgress: min(1, max(0, max(fixAlong, limit) / length))
    )
  }

  /// Off the route the CarPlay map carries the vehicle on as free drive does
  /// (`navOSSCarPlayFreeDrivePosition`): along the fix's own course, from its capture time, at
  /// the speed it reported (believable: at most `maximumPlausibleSpeedMetersPerSecond`), for the
  /// same bounded time, with no limit along the route (`limitProgress` is nil). Only a fix whose
  /// course proves the direction of travel, accurate enough to place the vehicle
  /// (`navigationPoorAccuracyMeters`), and off the road along all of the route
  /// (`NavigationCore.isClearOfRoute`, further than the map's
  /// `navOSSCarPlayPathInterpolationMaxOffsetMeters`): nearer, the map would put the vehicle on the
  /// road and carry it along the route the driver left, through its turns, or along a later pass
  /// of it.
  private func offRouteCarPlayRunOn(
    for snapshot: NavigationSnapshot,
    fixTimestamp: TimeInterval
  ) -> NavOSSCarPlayRunOn? {
    guard snapshot.matchedCoordinate == nil, snapshot.rawCourseDegrees != nil,
      let raw = snapshot.rawCoordinate,
      let accuracy = snapshot.horizontalAccuracyMeters, accuracy <= navigationPoorAccuracyMeters,
      let speed = snapshot.speedMetersPerSecond, speed.isFinite, speed >= 0,
      speed <= maximumPlausibleSpeedMetersPerSecond,
      core.isClearOfRoute(raw, accuracyMeters: accuracy)
    else { return nil }
    return NavOSSCarPlayRunOn(fixTimestamp: fixTimestamp, speedMetersPerSecond: speed)
  }
}
