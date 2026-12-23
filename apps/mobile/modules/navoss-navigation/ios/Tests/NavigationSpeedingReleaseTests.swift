import XCTest

@testable import NavOSSNavigationCore

final class NavigationSpeedingReleaseTests: XCTestCase {
  private var monitor = NavigationSpeedingMonitor()

  override func setUp() {
    monitor = NavigationSpeedingMonitor()
  }

  /// "At the limit" (tolerance 0) with the audible reminder on.
  private func update(_ kph: Double, limit: Int = 50, at time: TimeInterval) -> Bool {
    monitor.update(
      speedMetersPerSecond: kph / 3.6, speedLimitKph: limit,
      preferences: NavOSSNavigationPreferences(
        speedingToleranceKph: 0, speedingAudibleWarning: true),
      now: time)
  }

  func testSlowingToALegalSpeedEndsTheOverLimitState() {
    _ = update(52, at: 0)
    _ = update(52, at: 1)
    XCTAssertEqual(monitor.state, .overLimit)
    _ = update(48, at: 2)
    XCTAssertEqual(monitor.state, .withinLimit)
  }

  func testAHigherPostedLimitEndsTheOverLimitStateAtTheSameSpeed() {
    _ = update(58, at: 0)
    _ = update(58, at: 1)
    XCTAssertEqual(monitor.state, .overLimit)
    _ = update(58, limit: 60, at: 2)
    XCTAssertEqual(monitor.state, .withinLimit)
  }

  func testAReminderHeldBackByTheIntervalIsNotSpokenLaterAtALegalSpeed() {
    _ = update(55, at: 0)
    XCTAssertTrue(update(55, at: 1))
    _ = update(40, at: 5)
    _ = update(55, at: 20)
    XCTAssertFalse(update(55, at: 21), "a second episode inside the interval stays quiet")
    for second in 30...70 {
      XCTAssertFalse(update(48, at: TimeInterval(second)), "48 in a 50 zone at \(second) s")
    }
  }
}
