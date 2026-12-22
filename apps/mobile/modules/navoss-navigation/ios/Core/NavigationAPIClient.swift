import Foundation

#if canImport(FoundationNetworking) && !NAVOSS_HOST_HTTP
  import FoundationNetworking
#endif

/// One HTTP exchange as the API client describes it. The client builds every request and reads
/// every answer itself; a transport only carries them. On iOS that is `URLSession`; the Android
/// build hands them to Kotlin (docs/architecture/android-core.md) and leaves FoundationNetworking
/// out (`NAVOSS_HOST_HTTP`).
public struct NavOSSHTTPRequest: Equatable, Sendable {
  public let method: String
  public let url: URL
  public let headers: [String: String]
  public let body: Data?
  public let timeout: TimeInterval
}

public struct NavOSSHTTPResponse: Equatable, Sendable {
  public let statusCode: Int
  public let body: Data

  public init(statusCode: Int, body: Data) {
    self.statusCode = statusCode
    self.body = body
  }
}

/// A transport that could not reach the server (no connection, DNS, TLS, timeout): what a
/// `URLError` means to the client.
public struct NavOSSHTTPUnreachable: Error, Equatable, Sendable {
  public init() {}
}

public typealias NavOSSHTTPTransport =
  @Sendable (NavOSSHTTPRequest) async throws -> NavOSSHTTPResponse

public enum NavOSSNavigationAPIError: Error {
  case invalidConfiguration
  case invalidRequest
  case invalidResponse
  case serviceUnavailable
  /// The server answered 404: it does not offer the requested endpoint.
  case endpointNotFound
  /// A pass-through waypoint was requested from a server that only offers `/v1/routes`, which
  /// would turn it into a stop.
  case throughWaypointsUnsupported
  /// A place on a newly planned route is outside the coverage the server declares, named here
  /// as the server names it (e.g. "Calgary and Kelowna service areas").
  case outsideCoverage(String)
  /// The server answered 422: every place is covered but no road route joins them. Carries the
  /// server's own wording, the text the phone shows.
  case routeNotFound(NavOSSRouteProblem)
  /// The server refused the route request with a 400 and said why, for example "No route between
  /// these provinces" when no road it covers joins them. Carries the server's own wording.
  case routeRefused(NavOSSRouteProblem)

  /// The server's own title and detail for a route it will not plan, shown instead of a generic
  /// "unavailable" message; `nil` for every other failure.
  public var serverProblem: NavOSSRouteProblem? {
    switch self {
    case .routeNotFound(let problem), .routeRefused(let problem): problem
    default: nil
    }
  }
}

/// The server's explanation of a route it cannot plan (`ProblemDetails` title and detail).
public struct NavOSSRouteProblem: Equatable, Sendable {
  /// The title of the API's answer to a body that does not match its contract, which is how an
  /// API that predates an optional field (`trafficSources`, or origin heading and accuracy)
  /// rejects it. It is not a reason to show.
  static let contractRejectionTitle = "Invalid request"

  public let title: String
  public let detail: String

  /// Longest first, as `CPNavigationAlert` wants: the system shows the longest variant that fits.
  /// The shorter one is the detail's first sentence.
  public var detailVariants: [String] {
    guard let end = detail.firstIndex(of: "."), detail.index(after: end) < detail.endIndex else {
      return [detail]
    }
    return [detail, String(detail[...end])]
  }

  init?(problemDetails data: Data) {
    struct Body: Decodable {
      let detail: String
      let title: String
    }
    guard let body = try? JSONDecoder().decode(Body.self, from: data) else { return nil }
    let title = body.title.trimmingCharacters(in: .whitespacesAndNewlines)
    let detail = body.detail.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !title.isEmpty, !detail.isEmpty else { return nil }
    self.title = title
    self.detail = detail
  }
}

private struct SearchRequest: Encodable {
  let category: String?
  let includeDetails = true
  let latitude: Double?
  let limit: Int
  let longitude: Double?
  let q: String
  let sort: String?
}

private struct SearchResponse: Decodable {
  let results: [SearchResult]
}

private struct SearchResult: Decodable {
  let category: String
  let confidence: Double?
  let center: NavOSSCarPlayCoordinate
  let details: SearchPlaceDetails?
  let id: String
  let label: String
  let name: String
}

private struct SearchPlaceDetails: Decodable {
  let category: String?
}

public struct NavOSSNavigationRouteOrigin: Sendable {
  public let coordinate: NavOSSCarPlayCoordinate
  public let headingDegrees: Double?
  public let horizontalAccuracyMeters: Double?

  public init(
    coordinate: NavOSSCarPlayCoordinate,
    headingDegrees: Double? = nil,
    horizontalAccuracyMeters: Double? = nil
  ) {
    self.coordinate = coordinate
    self.headingDegrees = headingDegrees
    self.horizontalAccuracyMeters = horizontalAccuracyMeters
  }
}

/// Below this ground speed a fix's GPS course is noise.
let navOSSTrustworthyCourseMinimumSpeedMetersPerSecond = 2.0

/// The direction of travel a fix proves on its own: a real bearing (finite, 0..<360) reported
/// while moving at `navOSSTrustworthyCourseMinimumSpeedMetersPerSecond` or faster. One rule for a
/// reroute's origin heading, the course CarPlay falls back to off route, and the snapshot's
/// `rawCourseDegrees`.
func navOSSTrustworthyCourseDegrees(
  _ courseDegrees: Double?,
  speedMetersPerSecond: Double?
) -> Double? {
  guard let courseDegrees, let speedMetersPerSecond,
    courseDegrees.isFinite, (0..<360).contains(courseDegrees),
    speedMetersPerSecond.isFinite,
    speedMetersPerSecond >= navOSSTrustworthyCourseMinimumSpeedMetersPerSecond
  else {
    return nil
  }
  return courseDegrees
}

public func navOSSNavigationRouteOrigin(
  coordinate: NavOSSCarPlayCoordinate,
  courseDegrees: Double?,
  speedMetersPerSecond: Double?,
  horizontalAccuracyMeters: Double,
  ageSeconds: TimeInterval
) -> NavOSSNavigationRouteOrigin? {
  guard horizontalAccuracyMeters.isFinite,
    (0...100).contains(horizontalAccuracyMeters),
    ageSeconds >= -5,
    ageSeconds <= 15
  else {
    return nil
  }
  return NavOSSNavigationRouteOrigin(
    coordinate: coordinate,
    headingDegrees: navOSSTrustworthyCourseDegrees(
      courseDegrees, speedMetersPerSecond: speedMetersPerSecond),
    horizontalAccuracyMeters: horizontalAccuracyMeters
  )
}

public func navOSSShouldAcceptNavigationLocation(
  candidateTimestamp: TimeInterval,
  latestTimestamp: TimeInterval?,
  nowTimestamp: TimeInterval
) -> Bool {
  let ageSeconds = nowTimestamp - candidateTimestamp
  return ageSeconds >= -5 && ageSeconds <= 15
    && latestTimestamp.map { $0 <= candidateTimestamp } ?? true
}

private struct SafetyCameraResponse: Decodable {
  let cameras: [SafetyCameraRecord]
}

private struct SafetyCameraRecord: Decodable {
  let coordinate: NavOSSCarPlayCoordinate
  let direction: String
  let id: String
  let location: String
}

/// Answers routes and search from installed offline regions when the NavOSS service cannot be
/// reached. The app installs one at launch; without it the client is online-only.
public protocol NavOSSOfflineNavigationFallback: AnyObject, Sendable {
  var isNetworkAvailable: Bool { get }
  var hasInstalledRegions: Bool { get }
  func covers(_ points: [NavOSSCarPlayCoordinate]) -> Bool
  func offlineRoutes(
    origin: NavOSSCarPlayCoordinate,
    originHeadingDegrees: Double?,
    originHorizontalAccuracyMeters: Double?,
    destination: NavOSSCarPlayDestination,
    preferences: NavOSSRoutePreferences,
    alternatives: Int,
    waypoints: [NavOSSCarPlayDestination]
  ) async throws -> [NavOSSCarPlayTrip]
  func offlineSearch(
    query: String,
    proximity: NavOSSCarPlayCoordinate?,
    limit: Int,
    category: String?
  ) async throws -> [NavOSSCarPlayDestination]
}

public final class NavOSSNavigationAPIClient: @unchecked Sendable {
  /// Installed by the app at launch; every client created afterwards falls back to it.
  nonisolated(unsafe) public static var offlineFallback: NavOSSOfflineNavigationFallback?

  /// Online requests that offline data could answer give up sooner, so a dead connection
  /// does not hold a reroute for the full timeout.
  static let timeoutWithOfflineFallback: TimeInterval = 8

  private let baseURL: URL
  private let decoder = JSONDecoder()
  private let encoder = JSONEncoder()
  private let offlineFallback: NavOSSOfflineNavigationFallback?
  private let routesDiscovery: NavOSSRoutesEndpointDiscovery
  private let transport: NavOSSHTTPTransport

  #if !NAVOSS_HOST_HTTP
    public convenience init(
      baseURL: URL? = nil,
      session: URLSession = .shared,
      routesDiscovery: NavOSSRoutesEndpointDiscovery = .shared,
      offlineFallback: NavOSSOfflineNavigationFallback? = NavOSSNavigationAPIClient.offlineFallback
    ) throws {
      try self.init(
        baseURL: baseURL,
        transport: { request in
          var urlRequest = URLRequest(url: request.url)
          urlRequest.httpMethod = request.method
          urlRequest.httpBody = request.body
          for (field, value) in request.headers {
            urlRequest.setValue(value, forHTTPHeaderField: field)
          }
          urlRequest.timeoutInterval = request.timeout
          let (data, urlResponse) = try await session.data(for: urlRequest)
          guard let response = urlResponse as? HTTPURLResponse else {
            throw NavOSSNavigationAPIError.invalidResponse
          }
          return NavOSSHTTPResponse(statusCode: response.statusCode, body: data)
        },
        routesDiscovery: routesDiscovery,
        offlineFallback: offlineFallback
      )
    }
  #endif

  public init(
    baseURL: URL? = nil,
    transport: @escaping NavOSSHTTPTransport,
    routesDiscovery: NavOSSRoutesEndpointDiscovery = .shared,
    offlineFallback: NavOSSOfflineNavigationFallback? = NavOSSNavigationAPIClient.offlineFallback
  ) throws {
    guard let resolvedBaseURL = baseURL ?? Self.configuredBaseURL() else {
      throw NavOSSNavigationAPIError.invalidConfiguration
    }
    self.baseURL = resolvedBaseURL
    self.offlineFallback = offlineFallback
    self.routesDiscovery = routesDiscovery
    self.transport = transport
  }

  /// Whether an online failure should be answered from offline data: the service or the
  /// network was unreachable. A rejected request (400) is not retried offline.
  static func isUnreachable(_ error: Error) -> Bool {
    if isTransportFailure(error) { return true }
    if case NavOSSNavigationAPIError.serviceUnavailable = error { return true }
    return false
  }

  /// No answer at all (no connection, DNS, TLS, timeout), as opposed to an error answer.
  private static func isTransportFailure(_ error: Error) -> Bool {
    if error is NavOSSHTTPUnreachable { return true }
    #if !NAVOSS_HOST_HTTP
      if error is URLError { return true }
    #endif
    return false
  }

  public func search(
    query: String,
    proximity: NavOSSCarPlayCoordinate?,
    limit: Int = 8,
    category: String? = nil
  ) async throws -> [NavOSSCarPlayDestination] {
    guard let offlineFallback, offlineFallback.hasInstalledRegions else {
      return try await onlineSearch(
        query: query, proximity: proximity, limit: limit, category: category, timeout: 20)
    }
    func offline() async throws -> [NavOSSCarPlayDestination] {
      // Labelled so a driver never mistakes downloaded OpenStreetMap data for live search.
      try await offlineFallback.offlineSearch(
        query: query, proximity: proximity, limit: limit, category: category
      ).map {
        NavOSSCarPlayDestination(
          category: $0.category, id: $0.id, label: "Offline result · \($0.label)",
          latitude: $0.latitude, longitude: $0.longitude, name: $0.name)
      }
    }
    if !offlineFallback.isNetworkAvailable { return try await offline() }
    do {
      return try await onlineSearch(
        query: query, proximity: proximity, limit: limit, category: category,
        timeout: Self.timeoutWithOfflineFallback)
    } catch where Self.isUnreachable(error) {
      return try await offline()
    }
  }

  private func onlineSearch(
    query: String,
    proximity: NavOSSCarPlayCoordinate?,
    limit: Int,
    category: String?,
    timeout: TimeInterval
  ) async throws -> [NavOSSCarPlayDestination] {
    let roundedProximity = proximity.map {
      NavOSSCarPlayCoordinate(
        latitude: ($0.latitude * 1_000).rounded() / 1_000,
        longitude: ($0.longitude * 1_000).rounded() / 1_000
      )
    }
    let request = SearchRequest(
      category: category,
      latitude: roundedProximity?.latitude,
      limit: limit,
      longitude: roundedProximity?.longitude,
      q: query,
      sort: category == nil ? "relevance" : roundedProximity == nil ? nil : "distance"
    )
    let response: SearchResponse = try await post(
      path: "v1/search", body: request, timeout: timeout)
    return response.results.map {
      NavOSSCarPlayDestination(
        category: $0.category,
        placeCategory: $0.details?.category,
        searchConfidence: $0.confidence,
        id: $0.id,
        label: $0.label,
        latitude: $0.center.latitude,
        longitude: $0.center.longitude,
        name: $0.name
      )
    }
  }

  /// Fetches routes from `/v2/routes` unless the server's `/v2/config` declares only
  /// `/v1/routes`. Waypoints whose id is in `passThroughWaypointIds` steer the route without
  /// becoming stops (v2 `through` waypoints); a v1-only server cannot express that and the call
  /// throws `throughWaypointsUnsupported` instead of silently adding a stop.
  ///
  /// With `requireCoverage`, a route whose origin, stops or destination lie outside the coverage
  /// the server declares is refused with `outsideCoverage` before any route request. A reroute
  /// passes `false`: a trip between two covered places may cross uncovered roads.
  ///
  /// An installed offline region covering every stop also authorises the trip: the route comes
  /// from the device when the service is unreachable, or when the server's declared coverage
  /// does not include the trip. Online stays first whenever the network is up and the server
  /// covers the trip, so routing returns to the service as soon as it answers again.
  public func routes(
    origin: NavOSSCarPlayCoordinate,
    originHeadingDegrees: Double? = nil,
    originHorizontalAccuracyMeters: Double? = nil,
    destination: NavOSSCarPlayDestination,
    preferences: NavOSSRoutePreferences,
    alternatives: Int = 2,
    waypoints: [NavOSSCarPlayDestination] = [],
    passThroughWaypointIds: Set<String> = [],
    requireCoverage: Bool = true
  ) async throws -> [NavOSSCarPlayTrip] {
    func online(timeout: TimeInterval, hasOfflineAnswer: Bool) async throws -> [NavOSSCarPlayTrip] {
      try await onlineRoutes(
        origin: origin, originHeadingDegrees: originHeadingDegrees,
        originHorizontalAccuracyMeters: originHorizontalAccuracyMeters, destination: destination,
        preferences: preferences, alternatives: alternatives, waypoints: waypoints,
        passThroughWaypointIds: passThroughWaypointIds, requireCoverage: requireCoverage,
        timeout: timeout, hasOfflineAnswer: hasOfflineAnswer)
    }
    let points =
      [origin]
      + (waypoints + [destination]).map {
        NavOSSCarPlayCoordinate(latitude: $0.latitude, longitude: $0.longitude)
      }
    // Offline routes have no pass-through waypoints; such a trip stays online-only.
    guard let offlineFallback, passThroughWaypointIds.isEmpty, offlineFallback.covers(points)
    else {
      return try await online(timeout: 20, hasOfflineAnswer: false)
    }
    func offline() async throws -> [NavOSSCarPlayTrip] {
      try await offlineFallback.offlineRoutes(
        origin: origin, originHeadingDegrees: originHeadingDegrees,
        originHorizontalAccuracyMeters: originHorizontalAccuracyMeters, destination: destination,
        preferences: preferences, alternatives: alternatives, waypoints: waypoints)
    }
    if !offlineFallback.isNetworkAvailable { return try await offline() }
    do {
      return try await online(
        timeout: Self.timeoutWithOfflineFallback, hasOfflineAnswer: true)
    } catch where Self.isUnreachable(error) {
      return try await offline()
    } catch NavOSSNavigationAPIError.outsideCoverage {
      return try await offline()
    }
  }

  private func onlineRoutes(
    origin: NavOSSCarPlayCoordinate,
    originHeadingDegrees: Double?,
    originHorizontalAccuracyMeters: Double?,
    destination: NavOSSCarPlayDestination,
    preferences: NavOSSRoutePreferences,
    alternatives: Int,
    waypoints: [NavOSSCarPlayDestination],
    passThroughWaypointIds: Set<String>,
    requireCoverage: Bool,
    timeout: TimeInterval,
    hasOfflineAnswer: Bool
  ) async throws -> [NavOSSCarPlayTrip] {
    func request(_ version: NavigationRoutesAPIVersion) -> NavigationRouteRequest {
      NavigationRouteRequest(
        alternatives: alternatives,
        destination: NavOSSCarPlayCoordinate(
          latitude: destination.latitude,
          longitude: destination.longitude
        ),
        origin: origin,
        originHeadingDegrees: originHeadingDegrees,
        originHorizontalAccuracyMeters: originHorizontalAccuracyMeters,
        preferences: preferences,
        trafficSources: version == .v2 && routesDiscovery.declaresTrafficSources(for: baseURL)
          ? navOSSDeclaredTrafficSources : nil,
        waypoints: waypoints.isEmpty
          ? nil
          : waypoints.map {
            NavigationRouteWaypointRequest(
              latitude: $0.latitude,
              longitude: $0.longitude,
              type: version == .v2 && passThroughWaypointIds.contains($0.id) ? "through" : nil
            )
          }
      )
    }
    let stops = waypoints.filter { !passThroughWaypointIds.contains($0.id) }
    func trips(
      _ response: NavigationRouteResponseWire,
      _ version: NavigationRoutesAPIVersion
    ) throws -> [NavOSSCarPlayTrip] {
      let decoded = try navigationTrips(
        from: response,
        version: version,
        destination: destination,
        preferences: preferences,
        waypoints: stops
      )
      // A /v2/routes order is the server's recommendation, kept as sent: sourced traffic may
      // reorder routes only within the server's bounds (never onto more minor roads), and
      // re-sorting by duration here would undo them. Only the deployed /v1-only server, which has
      // no community traffic, is re-ordered with the shared `compareRouteAlternatives` rule.
      // "Fastest" naming (`navOSSCarPlayFastestRouteIndex`) follows duration, not position.
      return version == .v1 ? navOSSCarPlayTripsOrderedForDisplay(decoded) : decoded
    }

    let config = try await serverConfig(
      timeout: min(10, timeout), throwsWhenUnreachable: hasOfflineAnswer)
    if requireCoverage, let coverage = config?.coverage {
      let places =
        [origin]
        + (waypoints + [destination]).map {
          NavOSSCarPlayCoordinate(latitude: $0.latitude, longitude: $0.longitude)
        }
      guard places.allSatisfy(coverage.serves) else {
        throw NavOSSNavigationAPIError.outsideCoverage(coverage.displayName)
      }
    }
    if config?.routesVersion != .v1 {
      do {
        return try trips(
          try await postRoutes(path: "v2/routes", request(.v2), timeout: timeout), .v2)
      } catch NavOSSNavigationAPIError.endpointNotFound {
        routesDiscovery.record(.v1, for: baseURL)
      }
    }
    guard waypoints.allSatisfy({ !passThroughWaypointIds.contains($0.id) }) else {
      throw NavOSSNavigationAPIError.throughWaypointsUnsupported
    }
    return try trips(
      try await postRoutes(path: "v1/routes", request(.v1), timeout: timeout), .v1)
  }

  /// What the server's `/v2/config` declares, remembered per server. `nil` when the answer is
  /// unknown (a transient failure or an unreadable config); the caller then tries `/v2/routes`,
  /// falls back on 404 and refuses nothing locally. A server without `/v2/config` predates
  /// `/v2/routes`.
  ///
  /// With `throwsWhenUnreachable` (the trip can be routed on the device) a request that got no
  /// answer is thrown, so a dead connection is waited for once and not again by the route request.
  private func serverConfig(
    timeout: TimeInterval,
    throwsWhenUnreachable: Bool
  ) async throws -> NavigationServerConfig? {
    if let known = routesDiscovery.config(for: baseURL) {
      return known
    }
    let request = NavOSSHTTPRequest(
      method: "GET", url: baseURL.appending(path: "v2/config"), headers: [:], body: nil,
      timeout: timeout)
    let config: NavigationServerConfig
    do {
      config = try await send(request)
    } catch NavOSSNavigationAPIError.endpointNotFound {
      config = NavigationServerConfig(routesVersion: .v1)
    } catch where throwsWhenUnreachable && Self.isTransportFailure(error) {
      throw error
    } catch {
      return nil
    }
    routesDiscovery.record(config, for: baseURL)
    return config
  }

  /// Posts a route request, retrying once without its newest optional field
  /// (`NavigationRouteRequest.withoutNewestOptionalField`) when the server rejects the body as
  /// not matching its contract (an older API did not accept that field). A 400 that gives
  /// another reason is `routeRefused` and is not sent again: the server refused the route
  /// itself, and would refuse it without the optional fields too. One retry at most.
  ///
  /// When the retry without `trafficSources` is answered (a route, or the server's refusal of
  /// the route itself), the server is remembered as rejecting the declaration
  /// (`NavOSSRoutesEndpointDiscovery.recordTrafficSourcesRejected`), so later requests in this
  /// process do not pay the failed request first; unless the server's config was fetched or
  /// another declared request was answered while this one was in flight, which an upgraded
  /// server does. An answered declared request clears the memory.
  private func postRoutes(
    path: String,
    _ request: NavigationRouteRequest,
    timeout: TimeInterval
  ) async throws -> NavigationRouteResponseWire {
    let declared = request.trafficSources != nil
    let generation = routesDiscovery.trafficSourcesGeneration(for: baseURL)
    do {
      let response: NavigationRouteResponseWire = try await post(
        path: path, body: request, timeout: timeout, routeProblems: true)
      if declared { routesDiscovery.recordTrafficSourcesAccepted(for: baseURL) }
      return response
    } catch NavOSSNavigationAPIError.invalidRequest {
      guard let fallback = request.withoutNewestOptionalField() else {
        throw NavOSSNavigationAPIError.invalidRequest
      }
      do {
        let response: NavigationRouteResponseWire = try await post(
          path: path, body: fallback, timeout: timeout, routeProblems: true)
        if declared {
          routesDiscovery.recordTrafficSourcesRejected(for: baseURL, sentAt: generation)
        }
        return response
      } catch let error as NavOSSNavigationAPIError where error.serverProblem != nil {
        if declared {
          routesDiscovery.recordTrafficSourcesRejected(for: baseURL, sentAt: generation)
        }
        throw error
      }
    } catch let error as NavOSSNavigationAPIError where declared && error.serverProblem != nil {
      routesDiscovery.recordTrafficSourcesAccepted(for: baseURL)
      throw error
    }
  }

  /// Fixed safety cameras for native alert eligibility. Records with an unknown direction are
  /// dropped rather than guessed.
  public func safetyCameras() async throws -> [NavOSSSafetyCamera] {
    let request = NavOSSHTTPRequest(
      method: "GET", url: baseURL.appending(path: "v1/cameras"), headers: [:], body: nil,
      timeout: 20)
    let response: SafetyCameraResponse = try await send(request)
    return response.cameras.compactMap { record in
      guard let direction = NavOSSSafetyCamera.Direction(rawValue: record.direction),
        record.coordinate.isValid
      else {
        return nil
      }
      return NavOSSSafetyCamera(
        id: record.id,
        latitude: record.coordinate.latitude,
        longitude: record.coordinate.longitude,
        direction: direction,
        location: record.location
      )
    }
  }

  private func post<Request: Encodable, Response: Decodable>(
    path: String,
    body: Request,
    timeout: TimeInterval = 20,
    routeProblems: Bool = false
  ) async throws -> Response {
    let request = NavOSSHTTPRequest(
      method: "POST",
      url: baseURL.appending(path: path),
      headers: ["content-type": "application/json"],
      body: try encoder.encode(body),
      timeout: timeout
    )
    return try await send(request, routeProblems: routeProblems)
  }

  /// `routeProblems`: a 400 in the problem shape is the server refusing a route and saying why.
  private func send<Response: Decodable>(
    _ request: NavOSSHTTPRequest,
    routeProblems: Bool = false
  ) async throws -> Response {
    let response = try await transport(request)
    let data = response.body
    guard response.statusCode != 400 else {
      // The API's contract rejection ("Invalid request") explains nothing a driver can use.
      if routeProblems, let problem = NavOSSRouteProblem(problemDetails: data),
        problem.title != NavOSSRouteProblem.contractRejectionTitle
      {
        throw NavOSSNavigationAPIError.routeRefused(problem)
      }
      throw NavOSSNavigationAPIError.invalidRequest
    }
    guard response.statusCode != 404 else {
      throw NavOSSNavigationAPIError.endpointNotFound
    }
    if response.statusCode == 422, let problem = NavOSSRouteProblem(problemDetails: data) {
      throw NavOSSNavigationAPIError.routeNotFound(problem)
    }
    guard (200..<300).contains(response.statusCode) else {
      throw NavOSSNavigationAPIError.serviceUnavailable
    }
    do {
      return try decoder.decode(Response.self, from: data)
    } catch {
      throw NavOSSNavigationAPIError.invalidResponse
    }
  }

  private static func configuredBaseURL() -> URL? {
    guard let value = Bundle.main.object(forInfoDictionaryKey: "NavOSSAPIURL") as? String else {
      return nil
    }
    return URL(string: value)
  }
}
