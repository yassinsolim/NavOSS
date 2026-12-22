import XCTest

@testable import NavOSSNavigationCore

/// A phone that reports a network which carries nothing, with an offline region installed.
final class OfflineDeadConnectionTests: XCTestCase {
  private final class Fallback: NavOSSOfflineNavigationFallback {
    let isNetworkAvailable = true
    let hasInstalledRegions = true

    func covers(_ points: [NavOSSCarPlayCoordinate]) -> Bool { true }

    func offlineRoutes(
      origin: NavOSSCarPlayCoordinate, originHeadingDegrees: Double?,
      originHorizontalAccuracyMeters: Double?, destination: NavOSSCarPlayDestination,
      preferences: NavOSSRoutePreferences, alternatives: Int, waypoints: [NavOSSCarPlayDestination]
    ) async throws -> [NavOSSCarPlayTrip] {
      try navOSSOfflineTrips(
        fromValhallaJSON: OfflineFixtures.data("calgary-roundabout.response.json"),
        destination: destination, waypoints: waypoints, preferences: preferences)
    }

    func offlineSearch(
      query: String, proximity: NavOSSCarPlayCoordinate?, limit: Int, category: String?
    ) async throws -> [NavOSSCarPlayDestination] { [] }
  }

  private actor Requests {
    private(set) var all: [NavOSSHTTPRequest] = []
    func record(_ request: NavOSSHTTPRequest) { all.append(request) }
  }

  /// The server's config used to be waited for (10 s) before the route request was even sent, which
  /// then waited 8 s more: 18 s without a route while the region on the phone could answer.
  func testADeadConnectionIsWaitedForOnceBeforeTheOfflineRoute() async throws {
    let requests = Requests()
    let client = try NavOSSNavigationAPIClient(
      baseURL: XCTUnwrap(URL(string: "https://api.invalid")),
      transport: { request in
        await requests.record(request)
        throw NavOSSHTTPUnreachable()
      },
      routesDiscovery: NavOSSRoutesEndpointDiscovery(),
      offlineFallback: Fallback())
    let trips = try await client.routes(
      origin: NavOSSCarPlayCoordinate(latitude: 51.0037312, longitude: -114.126945),
      destination: NavOSSCarPlayDestination(
        id: "d", label: "D", latitude: 51.0058566, longitude: -114.1293373, name: "D"),
      preferences: NavOSSRoutePreferences())
    XCTAssertEqual(trips.first?.source, "offline-valhalla")
    let sent = await requests.all
    XCTAssertEqual(sent.map(\.url.path), ["/v2/config"])
    XCTAssertLessThanOrEqual(
      sent.map(\.timeout).reduce(0, +), NavOSSNavigationAPIClient.timeoutWithOfflineFallback)
  }
}
