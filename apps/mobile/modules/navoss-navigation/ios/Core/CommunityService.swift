import Foundation

extension Notification.Name {
  /// Posted by `NavOSSCommunityService.shared` when reports, availability or traffic-sharing
  /// state change, on an arbitrary queue.
  public static let navOSSCommunityStateDidChange = Notification.Name(
    "org.navoss.mobile.community-state-did-change"
  )
}

/// What the community features can do right now, for the phone and CarPlay.
public struct NavOSSCommunityAvailability: Equatable, Sendable {
  /// `features.communityReports` from `/v2/config`; `nil` until the server has answered.
  public let reportsLive: Bool?
  /// This device and build can sign writes (App Attest, or the DEBUG development key).
  public let canWrite: Bool
  /// An installation key id is stored.
  public let hasIdentity: Bool
  public let trafficSharing: NavOSSTrafficSharingState
}

/// Alert and prompt state during guidance, for presenters.
public struct NavOSSCommunityNavigationAlerts: Equatable, Sendable {
  public let reportAlert: NavOSSCommunityReportAlert?
  public let stillTherePrompt: NavOSSCommunityStillTherePrompt?
}

/// Shared by the phone and CarPlay: community reports (fetch, submit, vote, withdraw, reset)
/// and the community-traffic uploader, driven by the navigation service's hooks. Reports are
/// published to `NavOSSCarPlayMapAlertStore` so the CarPlay map draws them. Holds reports,
/// own-report ids, credentials and probes in memory only; the only persisted state is the
/// Keychain key id and the preferences in `NavOSSCommunityPreferencesStore`.
public final class NavOSSCommunityService: @unchecked Sendable {
  public static let shared = NavOSSCommunityService()

  /// `/v2/config` is re-read at most this often.
  static let featuresRefreshSeconds: TimeInterval = 600

  private var cache = NavOSSCommunityReportCache()
  private let client: NavOSSCommunityClient?
  private var corridorFetchInFlight = false
  private var featuresFetchedAt: Date?
  private var featuresTask: Task<Bool?, Never>?
  private let lock = NSRecursiveLock()
  private var monitor = NavigationCommunityReportMonitor()
  private var navigationActive = false
  private let notificationCenter: NotificationCenter
  private let now: @Sendable () -> Date
  private var ownReportIds: Set<String> = []
  private let preferencesStore: NavOSSCommunityPreferencesStore
  private var preferencesObserver: NSObjectProtocol?
  private var protectedPoints: [NavOSSCarPlayCoordinate] = []
  private var reportsLive: Bool?
  private var routeGeometry: [NavOSSCarPlayCoordinate] = []
  private var routeLengthMeters = 0.0
  private var routeProgress = 0.0
  /// The last traffic-switch write applied (see `NavOSSCommunityPreferencesStore.trafficSharing`).
  private var trafficSwitchSequence: UInt64 = 0
  private let trafficEmbargo: NavOSSTrafficEmbargoStore
  private var lastTrafficTick: Date?
  let traffic: NavOSSTrafficSharingSession?
  private var trafficState: NavOSSTrafficSharingState = .off
  private let alertStore: NavOSSCarPlayMapAlertStore
  /// Saved Home and Work, which a public report must not reveal without confirmation.
  var homeAndWork: () -> [NavOSSCarPlayCoordinate] = {
    let catalog = NavOSSCarPlayDestinationStore.shared.snapshot()
    return [catalog.home, catalog.work].compactMap { $0 }.map {
      NavOSSCarPlayCoordinate(latitude: $0.latitude, longitude: $0.longitude)
    }
  }

  /// `trafficTransport`, `trafficEmbargo` and `now` replace the uploader's client, its persisted
  /// `403` deadline and its clock (tests). `now` is also the clock for the `/v2/config` age.
  init(
    client: NavOSSCommunityClient? = NavOSSCommunityService.defaultClient(),
    preferencesStore: NavOSSCommunityPreferencesStore = .shared,
    alertStore: NavOSSCarPlayMapAlertStore = .shared,
    notificationCenter: NotificationCenter = .default,
    trafficTransport: NavOSSTrafficTransport? = nil,
    trafficEmbargo: NavOSSTrafficEmbargoStore = .shared,
    now: @escaping @Sendable () -> Date = { Date() }
  ) {
    self.client = client
    self.now = now
    self.preferencesStore = preferencesStore
    self.alertStore = alertStore
    self.notificationCenter = notificationCenter
    self.trafficEmbargo = trafficEmbargo
    let sink = TrafficStateSink()
    let transport: NavOSSTrafficTransport? = trafficTransport ?? client
    traffic = transport.map { transport in
      NavOSSTrafficSharingSession(
        transport: transport,
        now: now,
        embargo: trafficEmbargo,
        onStateChange: { state in sink.service?.trafficStateDidChange(state) }
      )
    }
    sink.service = self
    preferencesObserver = notificationCenter.addObserver(
      forName: .navOSSCommunityPreferencesDidChange,
      object: preferencesStore,
      queue: nil
    ) { [weak self] notification in
      self?.preferencesDidChange(notification)
    }
    let (sharing, sequence) = preferencesStore.trafficSharing()
    trafficSwitchSequence = sequence
    traffic?.switchDidChange(sharing)
  }

  deinit {
    if let preferencesObserver { notificationCenter.removeObserver(preferencesObserver) }
  }

  /// The configured API (`NavOSSAPIURL`) with the best attestation this build has.
  static func defaultClient() -> NavOSSCommunityClient? {
    guard let value = Bundle.main.object(forInfoDictionaryKey: "NavOSSAPIURL") as? String,
      let url = URL(string: value)
    else {
      return nil
    }
    let keychain = NavOSSCommunityKeychain()
    // Ephemeral: no disk URL cache, so report answers and credentials stay in memory only.
    let configuration = URLSessionConfiguration.ephemeral
    configuration.urlCache = nil
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    return NavOSSCommunityClient(
      baseURL: url, provider: defaultProvider(store: keychain), store: keychain,
      session: URLSession(configuration: configuration))
  }

  static func defaultProvider(store: NavOSSCommunitySecretStore) -> NavOSSCommunityAttestationProvider {
    #if canImport(DeviceCheck) && os(iOS)
      // Only a build signed with the App Attest entitlement may use it; without it the app
      // stays in the calm "not supported" state (reports private, traffic not available).
      if Bundle.main.object(forInfoDictionaryKey: "NavOSSAppAttestEnabled") as? Bool == true {
        let appAttest = NavOSSAppAttestProvider()
        if appAttest.isSupported { return appAttest }
      }
    #endif
    #if DEBUG
      // Simulator and other DEBUG builds without App Attest: a software key, accepted only by a
      // server in allow-development mode, as an untrusted installation. Compiled out of Release.
      if let teamId = Bundle.main.object(forInfoDictionaryKey: "NavOSSDevelopmentAppAttestTeamID")
        as? String,
        teamId.count == 10,
        let bundleId = Bundle.main.bundleIdentifier
      {
        return NavOSSDevelopmentAttestationProvider(teamId: teamId, bundleId: bundleId, store: store)
      }
    #endif
    return NavOSSUnavailableAttestationProvider()
  }

  // MARK: State

  public func availability() async -> NavOSSCommunityAvailability {
    let hasIdentity = await client?.hasIdentity ?? false
    return lock.withLock {
      NavOSSCommunityAvailability(
        reportsLive: client == nil ? false : reportsLive,
        canWrite: client?.canWrite ?? false,
        hasIdentity: hasIdentity,
        trafficSharing: trafficState
      )
    }
  }

  /// The traffic-sharing state as last reported, for synchronous presenters (CarPlay lists).
  public func trafficSharingState() -> NavOSSTrafficSharingState {
    lock.withLock { trafficState }
  }

  public func preferences() -> NavOSSCommunityPreferences {
    preferencesStore.load()
  }

  /// Reads `/v2/config` when it is unknown or old. Returns whether reports are live.
  @discardableResult
  public func refreshFeatures(force: Bool = false) async -> Bool {
    guard let client else { return false }
    let task: Task<Bool?, Never>? = lock.withLock {
      // A failed or negative answer is remembered as long as a positive one, so a server
      // without community features (404, offline) is asked at most once per interval.
      if !force, let featuresFetchedAt,
        now().timeIntervalSince(featuresFetchedAt) < Self.featuresRefreshSeconds
      {
        return nil
      }
      if let featuresTask { return featuresTask }
      let task = Task<Bool?, Never> { try? await client.features().communityReports }
      featuresTask = task
      return task
    }
    // Still fresh: answer from memory and leave the read time alone. Guidance asks every few
    // seconds, so stamping here would keep an old answer fresh for the whole trip.
    guard let task else { return lock.withLock { reportsLive ?? false } }
    let live = await task.value
    var changed = false
    lock.withLock {
      featuresTask = nil
      featuresFetchedAt = now()
      if let live {
        changed = reportsLive != live
        reportsLive = live
        if !live {
          cache.clear()
          monitor.setReports([])
        }
      }
    }
    if changed {
      publishReports()
    }
    return live ?? lock.withLock { reportsLive ?? false }
  }

  /// Probe uploads by server outcome this process: counts only.
  public func trafficOutcomeCounts() async -> [String: Int] {
    await traffic?.outcomeCounts ?? [:]
  }

  public func reports() -> [NavOSSCommunityReport] {
    lock.withLock { cache.active(now: Date()) }
  }

  public func isOwn(_ reportId: String) -> Bool {
    lock.withLock { ownReportIds.contains(reportId) }
  }

  public func navigationAlerts() -> NavOSSCommunityNavigationAlerts {
    lock.withLock {
      NavOSSCommunityNavigationAlerts(
        reportAlert: monitor.activeAlert, stillTherePrompt: monitor.stillTherePrompt)
    }
  }

  // MARK: Reports

  /// Fetches the area unless a fresh answer already covers it, and returns the active reports
  /// inside it. The box must be at most 0.5° per side.
  public func fetchReports(in bounds: NavOSSCommunityBounds) async throws -> [NavOSSCommunityReport] {
    guard let client else { throw NavOSSCommunityFailure.serviceUnavailable(retryAfterSeconds: nil) }
    guard bounds.isValid, bounds.north - bounds.south <= 0.5, bounds.east - bounds.west <= 0.5
    else {
      throw NavOSSCommunityFailure.invalidRequest
    }
    guard await refreshFeatures() else { return [] }
    let shouldFetch: Bool = lock.withLock {
      let now = Date()
      guard cache.needsFetch(bounds, now: now) else { return false }
      cache.markFetching(now: now)
      return true
    }
    if shouldFetch {
      let page = try await client.reports(in: bounds)
      lock.withLock { cache.store(page.reports, for: bounds, now: Date()) }
      publishReports()
    }
    return lock.withLock { cache.active(now: Date()).filter { bounds.contains($0.coordinate) } }
  }

  /// Places a public report could reveal: within `tripEndTrimMeters` of the current trip's
  /// start, destination or stops, or of saved Home and Work.
  public func isNearPrivatePlace(_ coordinate: NavOSSCarPlayCoordinate) -> Bool {
    let catalog = homeAndWork()
    let places = lock.withLock { protectedPoints } + catalog
    let point = NavigationCoordinate(latitude: coordinate.latitude, longitude: coordinate.longitude)
    return places.contains {
      navigationDistanceMeters(
        from: point, to: NavigationCoordinate(latitude: $0.latitude, longitude: $0.longitude)) < 400
    }
  }

  /// Submits a public report. Refused, with nothing sent, unless the driver has switched
  /// **Share road reports** on, and near a private place unless `confirmedNearPrivatePlace`.
  public func submitReport(
    type: NavOSSCarPlayReportType,
    coordinate: NavOSSCarPlayCoordinate,
    heading: Int?,
    confirmedNearPrivatePlace: Bool = false
  ) async throws -> NavOSSCommunitySubmission {
    guard let client else { throw NavOSSCommunityFailure.serviceUnavailable(retryAfterSeconds: nil) }
    guard preferencesStore.load().sharesRoadReports else { throw NavOSSCommunityFailure.notShared }
    guard confirmedNearPrivatePlace || !isNearPrivatePlace(coordinate) else {
      throw NavOSSCommunityFailure.nearPrivatePlace
    }
    guard await refreshFeatures() else {
      throw NavOSSCommunityFailure.serviceUnavailable(retryAfterSeconds: nil)
    }
    let submission = try await client.submitReport(type: type, coordinate: coordinate, heading: heading)
    lock.withLock {
      ownReportIds.insert(submission.reportId)
      monitor.markOwn(submission.reportId)
    }
    notifyStateChange()
    return submission
  }

  /// Votes on a report. `observedAt` must be a fresh device position near the report.
  @discardableResult
  public func vote(
    reportId: String,
    vote: NavOSSCommunityVote,
    observedAt: NavOSSCarPlayCoordinate
  ) async throws -> Bool {
    guard let client else { throw NavOSSCommunityFailure.serviceUnavailable(retryAfterSeconds: nil) }
    lock.withLock { monitor.resolvePrompt(reportId: reportId) }
    let active = try await client.vote(reportId: reportId, vote: vote, observedAt: observedAt)
    // Ended on the server, or this driver just said it is gone: stop drawing it here. Other
    // drivers see whatever the server decides on their next read.
    if !active || vote == .notPresent {
      lock.withLock {
        cache.remove(id: reportId)
        monitor.setReports(cache.active(now: Date()))
      }
      publishReports()
    }
    return active
  }

  /// "Still there?" dismissed: nothing is sent.
  public func dismissStillThere(reportId: String) {
    lock.withLock { monitor.resolvePrompt(reportId: reportId) }
    notifyStateChange()
  }

  public func withdraw(reportId: String) async throws {
    guard let client else { throw NavOSSCommunityFailure.serviceUnavailable(retryAfterSeconds: nil) }
    try await client.withdraw(reportId: reportId)
    lock.withLock {
      ownReportIds.remove(reportId)
      cache.remove(id: reportId)
      monitor.setReports(cache.active(now: Date()))
    }
    publishReports()
  }

  /// "Reset community identity": switches **Share road reports** and **Share traffic speeds**
  /// off (sharing again needs a new opt-in, even if the deletion below fails), stops the
  /// uploader and forgets the stored `403` deadline (it dates the old installation's
  /// registration), then deletes the installation and its reports and votes on the server and
  /// forgets the key. The next write registers a new, unrelated installation.
  public func resetIdentity() async throws {
    guard let client else { return }
    preferencesStore.setSharesTrafficSpeeds(false)
    preferencesStore.setSharesRoadReports(false)
    await traffic?.settled()
    trafficEmbargo.clear()
    try await client.deleteInstallation()
    lock.withLock {
      ownReportIds.removeAll()
      cache.clear()
      monitor.setReports([])
    }
    publishReports()
  }

  // MARK: Navigation hooks (called by NavOSSNavigationService)

  /// Turn-by-turn guidance started on `trip`; `restored` when it resumes a trip saved before a
  /// relaunch (no traffic is shared on it, see `NavOSSTrafficSharingSession.startTrip`).
  public func navigationDidStart(_ trip: NavOSSCarPlayTrip, restored: Bool = false) {
    lock.withLock {
      navigationActive = true
      routeGeometry = trip.geometry
      routeLengthMeters = navOSSRouteLengthMeters(trip.geometry)
      routeProgress = 0
      protectedPoints = Self.protectedPoints(trip)
      monitor.setReports(cache.active(now: Date()))
      monitor.startTrip(geometry: trip.geometry, maneuverAlongMeters: Self.maneuvers(trip))
    }
    // Independent: a slow credential request must not delay the reports on the route ahead.
    let points = lock.withLock { protectedPoints }
    traffic?.navigationDidStart(protectedPoints: points, restored: restored)
    Task { await refreshCorridor() }
  }

  /// A reroute or edited stops on the same trip.
  public func navigationRouteDidChange(_ trip: NavOSSCarPlayTrip) {
    let points: [NavOSSCarPlayCoordinate] = lock.withLock {
      routeGeometry = trip.geometry
      routeLengthMeters = navOSSRouteLengthMeters(trip.geometry)
      routeProgress = 0
      monitor.replaceRoute(geometry: trip.geometry, maneuverAlongMeters: Self.maneuvers(trip))
      let added = Self.protectedPoints(trip).filter { !protectedPoints.contains($0) }
      protectedPoints += added
      return added
    }
    traffic?.routeDidAddStops(points)
    Task { await refreshCorridor() }
  }

  /// Arrival or the end of guidance: trip-scoped traffic state is discarded.
  public func navigationDidEnd() {
    let wasActive: Bool = lock.withLock {
      let wasActive = navigationActive
      navigationActive = false
      routeGeometry = []
      protectedPoints = []
      monitor.endTrip()
      return wasActive
    }
    guard wasActive else { return }
    // Synchronous: once this returns no probe upload is created, and one in flight is cancelled.
    traffic?.navigationDidEnd()
    notifyStateChange()
  }

  /// A new matched position. Returns the report to announce now, if any (the caller speaks it
  /// subject to the sound mode and `announcesRoadReports`).
  public func navigationDidUpdate(routeProgress: Double, isTracking: Bool) -> NavOSSCommunityReportAlert? {
    lock.withLock {
      guard navigationActive else { return nil }
      self.routeProgress = routeProgress
      return monitor.update(
        alongMeters: routeLengthMeters > 0 ? routeProgress * routeLengthMeters : nil,
        isTracking: isTracking,
        now: Date().timeIntervalSinceReferenceDate
      )
    }
  }

  /// A real positioning fix during guidance (never a replayed or JavaScript-supplied one).
  public func navigationDidReceiveFix(_ fix: NavOSSTrafficFix) {
    guard let traffic, lock.withLock({ navigationActive }) else { return }
    Task { await traffic.ingest(fix) }
  }

  /// The navigation service's one-second clock.
  public func navigationClockTick() {
    let now = Date()
    let due: Bool = lock.withLock {
      guard navigationActive else { return false }
      if let lastTrafficTick, now.timeIntervalSince(lastTrafficTick) < 5 { return false }
      lastTrafficTick = now
      return true
    }
    guard due else { return }
    Task {
      await traffic?.tick()
      await refreshCorridor()
    }
  }

  #if targetEnvironment(simulator)
    /// CarPlay visual harness only: publishes fixture reports through the production cache and
    /// map-alert path, without the network.
    public func publishHarnessReports(_ reports: [NavOSSCommunityReport]) {
      lock.withLock {
        reportsLive = true
        cache.store(
          reports,
          for: NavOSSCommunityBounds(east: 180, north: 90, south: -90, west: -180),
          now: Date()
        )
      }
      publishReports()
    }
  #endif

  // MARK: Private

  /// Keeps the route ahead fetched during guidance, so CarPlay and alerts see reports on it.
  private func refreshCorridor() async {
    guard client != nil else { return }
    let bounds: NavOSSCommunityBounds? = lock.withLock {
      guard navigationActive, !corridorFetchInFlight else { return nil }
      return navOSSCommunityCorridorBounds(routeGeometry: routeGeometry, routeProgress: routeProgress)
    }
    guard let bounds, lock.withLock({ cache.needsFetch(bounds, now: Date()) }) else { return }
    lock.withLock { corridorFetchInFlight = true }
    defer { lock.withLock { corridorFetchInFlight = false } }
    _ = try? await fetchReports(in: bounds)
  }

  /// Any community preference changed. Only a traffic-switch write reaches the uploader, with
  /// the value it wrote, synchronously (turning sharing off has closed the upload gate when the
  /// setter returns). Writes from different threads may be delivered out of order: a write older
  /// than one already applied is ignored, and an on that follows a missed write discards the
  /// current collection first, so an off between two ons always takes the old batch and
  /// credential with it. Nothing here restarts a trip: the uploader keeps the trip's
  /// restrictions across toggles.
  private func preferencesDidChange(_ notification: Notification) {
    if let info = notification.userInfo,
      let enabled = info[NavOSSCommunityPreferencesStore.trafficValueKey] as? Bool,
      let sequence = info[NavOSSCommunityPreferencesStore.trafficSequenceKey] as? UInt64
    {
      lock.withLock {
        guard sequence > trafficSwitchSequence else { return }
        let restart = enabled && sequence != trafficSwitchSequence &+ 1
        trafficSwitchSequence = sequence
        traffic?.switchDidChange(enabled, restart: restart)
      }
    }
    notifyStateChange()
  }

  private func trafficStateDidChange(_ state: NavOSSTrafficSharingState) {
    lock.withLock { trafficState = state }
    // The server says it does not take traffic speeds (status not accepting, or no traffic
    // endpoint), or this device cannot attest: the switch is turned off rather than shown off
    // while kept on, so sharing needs a new opt-in once it is available. A 503 only pauses.
    if state == .unavailable(reason: .notAccepting) || state == .unavailable(reason: .unsupported),
      preferencesStore.load().sharesTrafficSpeeds
    {
      preferencesStore.setSharesTrafficSpeeds(false)
    }
    notifyStateChange()
  }

  /// Publishes active reports to the CarPlay map and the alert monitor.
  private func publishReports() {
    let reports: [NavOSSCommunityReport] = lock.withLock {
      let reports = cache.active(now: Date())
      monitor.setReports(reports)
      return reports
    }
    alertStore.publish(
      reports.map {
        NavOSSCarPlayMapAlert(id: "report-\($0.id)", kind: .report($0.type), coordinate: $0.coordinate)
      },
      source: .communityReports
    )
    notifyStateChange()
  }

  private func notifyStateChange() {
    notificationCenter.post(name: .navOSSCommunityStateDidChange, object: self)
  }

  private static func protectedPoints(_ trip: NavOSSCarPlayTrip) -> [NavOSSCarPlayCoordinate] {
    var points: [NavOSSCarPlayCoordinate] = []
    if let first = trip.geometry.first { points.append(first) }
    if let last = trip.geometry.last { points.append(last) }
    points.append(
      NavOSSCarPlayCoordinate(latitude: trip.destination.latitude, longitude: trip.destination.longitude))
    for waypoint in trip.waypoints ?? [] {
      points.append(NavOSSCarPlayCoordinate(latitude: waypoint.latitude, longitude: waypoint.longitude))
    }
    return points.filter(\.isValid)
  }

  private static func maneuvers(_ trip: NavOSSCarPlayTrip) -> [Double] {
    navOSSCommunityManeuverAlongMeters(trip)
  }
}

private final class TrafficStateSink: @unchecked Sendable {
  weak var service: NavOSSCommunityService?
}

func navOSSRouteLengthMeters(_ geometry: [NavOSSCarPlayCoordinate]) -> Double {
  zip(geometry, geometry.dropFirst()).reduce(0) { total, pair in
    total
      + navigationDistanceMeters(
        from: NavigationCoordinate(latitude: pair.0.latitude, longitude: pair.0.longitude),
        to: NavigationCoordinate(latitude: pair.1.latitude, longitude: pair.1.longitude)
      )
  }
}
