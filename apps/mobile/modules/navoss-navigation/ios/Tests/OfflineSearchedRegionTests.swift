import XCTest

@testable import NavOSSNavigationCore

final class OfflineSearchedRegionTests: XCTestCase {
  private let calgary = NavOSSCarPlayCoordinate(latitude: 51.0447, longitude: -114.0631)
  private let edmonton = NavOSSCarPlayCoordinate(latitude: 53.5461, longitude: -113.4938)
  private let vancouver = NavOSSCarPlayCoordinate(latitude: 49.2827, longitude: -123.1207)

  /// The Calgary pack from an older release, listed before the all-Alberta pack from a newer one.
  private func regions() throws -> [NavOSSOfflineInstalledRegion] {
    let manifest = try NavOSSOfflineManifest.parse(OfflineFixtures.data("manifest-2026-11-11.json"))
    return try [("calgary", "2026-10-01T20:00:00Z"), ("alberta", "2026-11-11T21:22:47Z")].map {
      id, osmTimestamp in
      NavOSSOfflineInstalledRegion(
        region: try XCTUnwrap(manifest.region(id: id)), bundleVersion: "bundle-\(id)",
        graphId: manifest.graph.id, osmTimestamp: osmTimestamp,
        installedAt: Date(timeIntervalSince1970: 0))
    }
  }

  func testTheDataDateIsTheSearchedRegionsAndNotTheFirstInstalled() throws {
    let regions = try regions()
    XCTAssertEqual(
      navOSSOfflineSearchedRegion(regions, proximity: edmonton)?.bundleVersion, "bundle-alberta")
    // Both packs cover Calgary; only the widest is searched.
    XCTAssertEqual(
      navOSSOfflineSearchedRegion(regions, proximity: calgary)?.bundleVersion, "bundle-alberta")
  }

  func testASearchOfEveryRegionStatesTheOldestData() throws {
    let regions = try regions()
    for proximity in [nil, vancouver] {
      XCTAssertEqual(
        navOSSOfflineSearchedRegion(regions.reversed(), proximity: proximity)?.osmTimestamp,
        "2026-10-01T20:00:00Z")
    }
    XCTAssertNil(navOSSOfflineSearchedRegion([], proximity: calgary))
  }
}
