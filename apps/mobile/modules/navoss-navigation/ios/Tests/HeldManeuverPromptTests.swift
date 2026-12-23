import XCTest

@testable import NavOSSNavigationCore

/// Prompts held back while CarPlay voice search records.
final class HeldManeuverPromptTests: XCTestCase {
  private func speaks(_ text: String, currentStep: Int?, after seconds: TimeInterval) -> Bool {
    NavOSSGuidanceAudioLifecycle.speaksHeldManeuver(
      text, heldStep: 4, currentStep: currentStep, heldSeconds: seconds)
  }

  func testAPassedManeuverIsNotSpoken() {
    XCTAssertFalse(speaks("Take exit 232.", currentStep: 5, after: 1))
    XCTAssertFalse(speaks("Take exit 232.", currentStep: nil, after: 1))
  }

  func testAnUpcomingManeuverIsSpokenHoweverLongTheCarWaited() {
    XCTAssertTrue(speaks("Turn right.", currentStep: 4, after: 20))
  }

  func testAnOutdatedDistanceIsNotSpoken() {
    XCTAssertTrue(speaks("In 1 kilometre, take exit 232.", currentStep: 4, after: 2))
    XCTAssertFalse(speaks("In 1 kilometre, take exit 232.", currentStep: 4, after: 8))
  }
}
