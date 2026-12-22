import XCTest

@testable import NavOSSNavigationCore

final class NavigationInstructionTextTests: XCTestCase {
  private func step(_ instruction: String, type: String = "turn", spoken: String? = nil)
    -> NavOSSCarPlayRouteStep
  {
    NavOSSCarPlayRouteStep(
      distanceMeters: 100, durationSeconds: 10,
      geometry: [
        NavOSSCarPlayCoordinate(latitude: 51.05, longitude: -114.07),
        NavOSSCarPlayCoordinate(latitude: 51.051, longitude: -114.07),
      ],
      instruction: instruction, maneuverType: type, roadName: "", spokenInstruction: spoken)
  }

  /// Recorded from production `/v1/routes` on 2026-11-13: Highway 1 joined to 16 Avenue NW.
  func testHighwayReferenceIsShownAsHighwayAndSpokenAsTheStreetName() {
    XCTAssertEqual(
      navOSSPresentedInstruction("Turn left onto 1/16 Avenue NW.", maneuverType: "turn"),
      "Turn left onto Highway 1 / 16 Avenue NW.")
    XCTAssertEqual(
      NavigationSpeechPlanner.maneuverPrompt(step("Turn left onto 1/16 Avenue NW.")),
      "Turn left onto 16 Avenue northwest.")
    // The phone already presents the text; speaking it again must give the same single name.
    XCTAssertEqual(
      NavigationSpeechPlanner.maneuverPrompt(step("Turn left onto Highway 1 / 16 Avenue NW.")),
      "Turn left onto 16 Avenue northwest.")
  }

  func testTwoStreetNamesAreShownBothAndSpokenOnce() {
    XCTAssertEqual(
      navOSSReadableRoadNames("Keep right to take Deerfoot Trail/2 toward Airport."),
      "Keep right to take Deerfoot Trail / Highway 2 toward Airport.")
    XCTAssertEqual(
      navOSSSpokenRoadNames("Keep right to take Deerfoot Trail/2 toward Airport."),
      "Keep right to take Deerfoot Trail toward Airport.")
    XCTAssertEqual(
      navOSSSpokenRoadNames("Turn right onto Memorial Drive/Parkdale Boulevard."),
      "Turn right onto Memorial Drive.")
    XCTAssertEqual(
      navOSSReadableRoadNames("Continue on Highway 2/Deerfoot Trail."),
      "Continue on Highway 2 / Deerfoot Trail.")
  }

  /// Recorded from production `/v2/routes` on 2026-12-22 (Edmonton, Kitchener, Peterborough,
  /// Kamloops): a number that belongs to a name is not a highway reference.
  func testNumberThatBelongsToANameStaysAsWritten() {
    for (written, shown) in [
      (
        "Take exit 394 onto 50 Street/125 Avenue toward Business Route.",
        "Take exit 394 onto 50 Street / 125 Avenue toward Business Route."
      ),
      ("Take the 7 East/8 East ramp.", "Take the 7 East / 8 East ramp."),
      (
        "Take exit 45B onto 7 North/7 West toward Fowlers Corners.",
        "Take exit 45B onto 7 North / 7 West toward Fowlers Corners."
      ),
      (
        "Turn left to take the 1 EAST/5 NORTH/97 SOUTH ramp toward Salmon Arm.",
        "Turn left to take the 1 EAST / 5 NORTH / 97 SOUTH ramp toward Salmon Arm."
      ),
      (
        "Turn right onto RR 58/Fischer-Hallman Road.",
        "Turn right onto RR 58 / Fischer-Hallman Road."
      ),
      // A bare number is still a highway, whatever follows it.
      ("Take the 53/Fairway Road exit.", "Take the Highway 53 / Fairway Road exit."),
      // Not recorded: a bare number before a comma or the end of the text.
      (
        "Turn left onto Macleod Trail/2A, then keep left.",
        "Turn left onto Macleod Trail / Highway 2A, then keep left."
      ),
      ("Macleod Trail/2A", "Macleod Trail / Highway 2A"),
    ] {
      XCTAssertEqual(navOSSReadableRoadNames(written), shown)
      XCTAssertEqual(navOSSReadableRoadNames(shown), shown)
    }
  }

  func testSingleNamesAreUnchanged() {
    for text in ["Turn left onto Macleod Trail SE.", "Take exit 248 toward Calgary."] {
      XCTAssertEqual(navOSSReadableRoadNames(text), text)
      XCTAssertEqual(navOSSSpokenRoadNames(text), text)
    }
  }

  func testArrivalStepDoesNotSayArrivedWhileAhead() {
    XCTAssertEqual(
      navOSSPresentedInstruction("You have arrived at your destination.", maneuverType: "arrive"),
      "Your destination is ahead.")
    XCTAssertEqual(
      navOSSPresentedInstruction("Your destination is on the right.", maneuverType: "arrive"),
      "Your destination is on the right.")
    XCTAssertEqual(
      NavigationSpeechPlanner.maneuverPrompt(
        step("You have arrived at your destination.", type: "arrive",
             spoken: "You have arrived at your destination.")),
      "Your destination is ahead.")
  }
}
