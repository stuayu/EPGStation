import Foundation
import Network
import XCTest

@testable import EPGSGateway

/// 排他的に読み書きする値 (テストの疑似サーバとテスト本体が別スレッドから触るため)
private final class Locked<T> {
  private let lock = NSLock()
  private var storage: T
  init(_ value: T) { storage = value }
  var value: T {
    get {
      lock.lock()
      defer { lock.unlock() }
      return storage
    }
    set {
      lock.lock()
      defer { lock.unlock() }
      storage = newValue
    }
  }
}

private func http(_ status: Int, _ body: String, headers: String = "") -> String {
  "HTTP/1.1 \(status) Test\r\n\(headers)Content-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)"
}

private func target(of head: String) -> String {
  head.components(separatedBy: " ").dropFirst().first ?? ""
}

private let lanChannelsJSON = #"[{"id":1,"name":"lan"}]"#

final class ServerSelectionTests: XCTestCase {
  var assets: URL!
  var stubs: [StubServer] = []
  var gateway: Gateway?

  override func setUpWithError() throws {
    assets = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: assets, withIntermediateDirectories: true)
  }

  override func tearDownWithError() throws {
    gateway?.stop()
    gateway = nil
    stubs = []
    try? FileManager.default.removeItem(at: assets)
  }

  /// 要求の生テキスト (head) から生のレスポンスを返す疑似サーバを作る
  private func makeStub(_ respond: @escaping (String) -> String) throws -> StubServer {
    let stub = try StubServer { head, connection in
      StubServer.send(respond(head), to: connection)
    }
    stubs.append(stub)
    return stub
  }

  /// 起動はしないゲートウェイを作る (コールバックを設定してから `startGateway` する)
  private func makeGateway(lan: StubServer?, external: StubServer, fingerprint: String? = nil)
    throws -> Gateway
  {
    let profile = try ServerProfile(
      id: UUID().uuidString, externalURL: "http://127.0.0.1:\(external.port)",
      lanURL: lan.map { "http://127.0.0.1:\($0.port)" }, expectedFingerprint: fingerprint)
    return try Gateway(profile: profile, assetsDirectory: assets)
  }

  private func startGateway(_ gateway: Gateway) {
    let ready = expectation(description: "gateway ready")
    gateway.start { result in
      if case .failure(let error) = result { XCTFail("\(error)") }
      ready.fulfill()
    }
    wait(for: [ready], timeout: 5)
    self.gateway = gateway
  }

  /// 上流選択の完了を待つ (queue 上の処理は直列なので、先に積んだ選択処理の後で返る)
  private func waitForQueue(_ gateway: Gateway) {
    let barrier = expectation(description: "queue barrier")
    gateway.getTrafficStats { _ in barrier.fulfill() }
    wait(for: [barrier], timeout: 5)
  }

  private func get(_ gateway: Gateway, _ path: String) throws -> (String, HTTPURLResponse) {
    var request = URLRequest(url: URL(string: "http://127.0.0.1:\(gateway.port)\(path)")!)
    request.setValue(gateway.secret, forHTTPHeaderField: "X-EPGS-Gateway-Secret")
    let session = URLSession(
      configuration: .ephemeral, delegate: NoRedirect(), delegateQueue: nil)
    let done = expectation(description: "response")
    var result: (String, HTTPURLResponse)?
    session.dataTask(with: request) { data, response, _ in
      if let r = response as? HTTPURLResponse {
        result = (String(decoding: data ?? Data(), as: UTF8.self), r)
      }
      done.fulfill()
    }.resume()
    wait(for: [done], timeout: 8)
    session.invalidateAndCancel()
    return try XCTUnwrap(result)
  }

  func testMatchingFingerprintAdoptsLAN() throws {
    let lan = try makeStub { head in
      if target(of: head) == "/api/channels" { return http(200, lanChannelsJSON) }
      return http(200, "lan")
    }
    let external = try makeStub { _ in http(200, "external") }
    let expected = serverFingerprint(channelsJSON: Data(lanChannelsJSON.utf8))
    let gw = try makeGateway(lan: lan, external: external, fingerprint: expected)
    startGateway(gw)
    XCTAssertEqual(try get(gw, "/api/test").0, "lan")
  }

  func testMismatchedFingerprintDoesNotAdoptLAN() throws {
    let lan = try makeStub { head in
      if target(of: head) == "/api/channels" { return http(200, lanChannelsJSON) }
      return http(200, "lan")
    }
    let external = try makeStub { _ in http(200, "external") }
    let other = serverFingerprint(channelsJSON: Data(#"[{"id":2}]"#.utf8))
    let gw = try makeGateway(lan: lan, external: external, fingerprint: other)
    startGateway(gw)
    XCTAssertEqual(try get(gw, "/api/test").0, "external")
  }

  func testReselectSwitchesToLANWhenItBecomesReachable() throws {
    let lanReady = Locked(false)
    let lan = try makeStub { head in
      lanReady.value ? http(200, "lan") : http(503, "")
    }
    let external = try makeStub { _ in http(200, "external") }
    let gw = try makeGateway(lan: lan, external: external)
    startGateway(gw)
    XCTAssertEqual(try get(gw, "/api/a").0, "external")

    lanReady.value = true
    gw.reselectUpstream()
    waitForQueue(gw)
    XCTAssertEqual(try get(gw, "/api/b").0, "lan")
  }

  func testReselectFallsBackToExternalWhenLANIsGone() throws {
    let lanReady = Locked(true)
    let lan = try makeStub { _ in
      lanReady.value ? http(200, "lan") : http(503, "")
    }
    let external = try makeStub { _ in http(200, "external") }
    let gw = try makeGateway(lan: lan, external: external)
    startGateway(gw)
    XCTAssertEqual(try get(gw, "/api/a").0, "lan")

    lanReady.value = false
    gw.reselectUpstream()
    waitForQueue(gw)
    XCTAssertEqual(try get(gw, "/api/b").0, "external")
  }

  func testImportedCookiesAreSentUpstream() throws {
    let seenHead = Locked("")
    let external = try makeStub { head in
      seenHead.value = head
      return http(200, "")
    }
    let gw = try makeGateway(lan: nil, external: external)
    startGateway(gw)
    let cookie = try XCTUnwrap(
      HTTPCookie(properties: [
        .domain: "127.0.0.1", .path: "/", .name: "session", .value: "imported",
      ]))
    gw.importCookies([cookie])
    XCTAssertEqual(try get(gw, "/api/x").1.statusCode, 200)
    XCTAssertTrue(seenHead.value.lowercased().contains("cookie: session=imported"), seenHead.value)
  }

  func testCloudflareRedirectCallsOnAuthRequired() throws {
    let external = try makeStub { _ in
      http(
        302, "",
        headers: "Location: https://team.cloudflareaccess.com/cdn-cgi/access/login\r\n")
    }
    let gw = try makeGateway(lan: nil, external: external)
    let required = expectation(description: "onAuthRequired")
    gw.onAuthRequired = { required.fulfill() }
    startGateway(gw)
    XCTAssertEqual(try get(gw, "/api/x").1.statusCode, 401)
    wait(for: [required], timeout: 5)
  }

  func testFingerprintIsReportedAfterSelection() throws {
    let external = try makeStub { head in
      if target(of: head) == "/api/channels" { return http(200, #"[{"id":5},{"id":1}]"#) }
      return http(200, "")
    }
    let gw = try makeGateway(lan: nil, external: external)
    let reported = expectation(description: "onFingerprint")
    let received = Locked<String?>(nil)
    gw.onFingerprint = { value in
      received.value = value
      reported.fulfill()
    }
    startGateway(gw)
    wait(for: [reported], timeout: 5)
    XCTAssertEqual(
      received.value, serverFingerprint(channelsJSON: Data(#"[{"id":1},{"id":5}]"#.utf8)))
  }

  func testServerFingerprintIgnoresChannelOrder() {
    let first = serverFingerprint(channelsJSON: Data(#"[{"id":10,"name":"a"},{"id":2}]"#.utf8))
    let second = serverFingerprint(channelsJSON: Data(#"[{"id":2},{"id":10,"name":"b"}]"#.utf8))
    XCTAssertEqual(first, second)
    // printf '2\n10' | shasum -a 256 と一致すること (数値昇順・改行連結)
    XCTAssertEqual(first, "18f7887bf8b2da2611fd0489e6fb7ae162f70e2a10846d2bbc6ca90e1650b6e0")
    XCTAssertNotEqual(first, serverFingerprint(channelsJSON: Data(#"[{"id":2}]"#.utf8)))
    XCTAssertNil(serverFingerprint(channelsJSON: Data(#"{"id":2}"#.utf8)))
    XCTAssertNil(serverFingerprint(channelsJSON: Data(#"[{"name":"x"}]"#.utf8)))
  }
}
