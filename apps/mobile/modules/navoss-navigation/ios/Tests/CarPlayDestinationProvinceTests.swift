import XCTest

@testable import NavOSSNavigationCore

final class CarPlayDestinationProvinceTests: XCTestCase {
  private func subtitle(name: String, label: String) -> String {
    NavOSSCarPlayDestination(
      category: "address", placeCategory: nil, searchConfidence: 0.9,
      id: "nominatim:way:1", label: label, latitude: 43.6488, longitude: -79.3817, name: name
    ).searchSubtitle
  }

  func testKeepsTheCityNextToAProvinceOutsideAlbertaAndBritishColumbia() {
    XCTAssertEqual(
      subtitle(
        name: "First Canadian Place",
        label: "First Canadian Place, 100 King Street West, Toronto, Ontario"
      ),
      "100 King Street West, Toronto, Ontario"
    )
    XCTAssertEqual(
      subtitle(name: "Depot", label: "Depot, 12, Main Street, Regina, SK"),
      "12 Main Street, Regina, SK"
    )
    XCTAssertEqual(
      subtitle(name: "Musée", label: "Musée, 1 Rue Laurier, Québec, Québec"),
      "1 Rue Laurier, Québec, Québec"
    )
  }

  func testLabelsWithoutAStreetOrCityAreUnchanged() {
    XCTAssertEqual(
      subtitle(name: "100 King Street West", label: "100 King Street West, Toronto, Ontario"),
      "Toronto, Ontario"
    )
    XCTAssertEqual(subtitle(name: "Toronto", label: "Toronto, Ontario"), "Ontario")
  }
}
