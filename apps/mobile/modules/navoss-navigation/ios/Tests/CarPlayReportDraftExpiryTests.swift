import XCTest

@testable import NavOSSNavigationCore

final class CarPlayReportDraftExpiryTests: XCTestCase {
  func testReadingErasesExpiredDraftsFromStorage() throws {
    let suiteName = "CarPlayReportDraftExpiryTests.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
    defer { defaults.removePersistentDomain(forName: suiteName) }
    let store = NavOSSCarPlayReportStore(
      defaults: defaults, key: "drafts", expirationInterval: 120)
    let start = Date(timeIntervalSince1970: 1_000)
    let point = NavOSSCarPlayCoordinate(latitude: 51.04, longitude: -114.07)
    store.record(.pothole, coordinate: point, now: start)
    store.record(.collision, coordinate: point, now: start.addingTimeInterval(60))

    XCTAssertEqual(store.load(now: start.addingTimeInterval(121)).map(\.type), [.collision])
    let stored = try XCTUnwrap(defaults.data(forKey: "drafts"))
    XCTAssertEqual(
      try JSONDecoder().decode([NavOSSCarPlayReportDraft].self, from: stored).map(\.type),
      [.collision])

    XCTAssertTrue(store.load(now: start.addingTimeInterval(181)).isEmpty)
    XCTAssertNil(defaults.data(forKey: "drafts"))
  }
}
