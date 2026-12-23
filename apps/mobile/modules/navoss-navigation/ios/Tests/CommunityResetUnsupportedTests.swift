import Foundation
import XCTest

@testable import NavOSSNavigationCore

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

final class CommunityResetUnsupportedTests: XCTestCase {
  override func tearDown() {
    CommunityStubProtocol.handler = nil
    CommunityStubProtocol.sent = []
  }

  /// A build without the App Attest entitlement installed over one that had registered: the key
  /// id is still in the Keychain, but nothing can be signed with it.
  func testResetThatCannotSignDoesNotClaimTheServerDeletedAnything() async throws {
    CommunityStubProtocol.sent = []
    CommunityStubProtocol.handler = { sent in
      XCTAssertEqual(sent.path, "/v2/community/challenges")
      return (200, ["challenge": "challenge", "expiresAt": "2026-11-12T18:09:00.000Z"], [:])
    }
    let store = NavOSSCommunityMemorySecretStore()
    XCTAssertTrue(store.set(Data("registered-key".utf8), for: NavOSSCommunityClient.keyIdAccount))
    let configuration = URLSessionConfiguration.ephemeral
    configuration.protocolClasses = [CommunityStubProtocol.self]
    let client = NavOSSCommunityClient(
      baseURL: URL(string: "http://127.0.0.1:3001")!,
      provider: NavOSSUnavailableAttestationProvider(),
      store: store,
      session: URLSession(configuration: configuration),
      discovery: NavOSSRoutesEndpointDiscovery())

    do {
      try await client.deleteInstallation()
      XCTFail("must not report success")
    } catch {
      XCTAssertEqual(error as? NavOSSCommunityFailure, .identityUnavailable)
    }
    XCTAssertFalse(CommunityStubProtocol.sent.contains { $0.method == "DELETE" })
    // Never stuck: the identity is forgotten on this device, so a second reset has nothing to do.
    XCTAssertNil(store.data(for: NavOSSCommunityClient.keyIdAccount))
    try await client.deleteInstallation()
  }
}
