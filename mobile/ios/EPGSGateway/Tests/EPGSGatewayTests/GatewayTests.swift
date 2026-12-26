import Foundation
import Network
import XCTest

@testable import EPGSGateway

final class StubServer {
  let listener: NWListener
  let queue = DispatchQueue(label: "gateway.tests.stub")
  let handler: (String, NWConnection) -> Void
  var port: UInt16 = 0
  let lock = NSLock()
  private var connections = 0
  var connectionCount: Int {
    lock.lock()
    defer { lock.unlock() }
    return connections
  }

  init(handler: @escaping (String, NWConnection) -> Void) throws {
    self.handler = handler
    let parameters = NWParameters.tcp
    parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
    listener = try NWListener(using: parameters)
    let ready = DispatchSemaphore(value: 0)
    listener.stateUpdateHandler = { state in
      if case .ready = state { ready.signal() }
    }
    listener.newConnectionHandler = { [weak self, handler, queue] connection in
      guard let self else { return }
      self.lock.lock()
      self.connections += 1
      self.lock.unlock()
      connection.start(queue: queue)
      Self.readHead(connection, buffer: Data(), handler: handler)
    }
    listener.start(queue: queue)
    guard ready.wait(timeout: .now() + 5) == .success, let port = listener.port else {
      throw NSError(domain: "StubServer", code: 1)
    }
    self.port = port.rawValue
  }

  static func readHead(
    _ connection: NWConnection, buffer: Data, handler: @escaping (String, NWConnection) -> Void
  ) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, done, error in
      var accumulated = buffer
      accumulated.append(data ?? Data())
      if accumulated.range(of: Data("\r\n\r\n".utf8)) != nil {
        handler(String(decoding: accumulated, as: UTF8.self), connection)
      } else if !done && error == nil {
        readHead(connection, buffer: accumulated, handler: handler)
      }
    }
  }

  static func send(_ text: String, to connection: NWConnection, close: Bool = true) {
    connection.send(
      content: Data(text.utf8),
      completion: .contentProcessed { _ in
        if close { connection.cancel() }
      })
  }

  deinit { listener.cancel() }
}

final class GatewayTests: XCTestCase {
  var stub: StubServer!
  var gateway: Gateway!
  var assets: URL!

  override func setUpWithError() throws {
    assets = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: assets, withIntermediateDirectories: true)
  }

  override func tearDownWithError() throws {
    gateway?.stop()
    stub = nil
    try? FileManager.default.removeItem(at: assets)
  }

  func start(subDirectory: String = "", handler: @escaping (String, NWConnection) -> Void) throws {
    stub = try StubServer(handler: handler)
    let profile = try ServerProfile(
      id: UUID().uuidString, externalURL: "http://127.0.0.1:\(stub.port)",
      subDirectory: subDirectory)
    gateway = try Gateway(profile: profile, assetsDirectory: assets)
    let ready = expectation(description: "gateway ready")
    gateway.start { result in
      if case .failure(let error) = result { XCTFail("\(error)") }
      ready.fulfill()
    }
    wait(for: [ready], timeout: 5)
  }

  func request(_ path: String, secret: Bool = true, headers: [String: String] = [:]) throws -> (
    Data, HTTPURLResponse
  ) {
    let url = URL(string: "http://127.0.0.1:\(gateway.port)\(path)")!
    var request = URLRequest(url: url)
    if secret { request.setValue(gateway.secret, forHTTPHeaderField: "X-EPGS-Gateway-Secret") }
    for (name, value) in headers {
      request.setValue(value, forHTTPHeaderField: name)
    }
    let config = URLSessionConfiguration.ephemeral
    let session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
    let done = expectation(description: "response")
    var result: (Data, HTTPURLResponse)?
    session.dataTask(with: request) { data, response, error in
      if let error { XCTFail("\(error)") }
      if let response = response as? HTTPURLResponse { result = (data ?? Data(), response) }
      done.fulfill()
    }.resume()
    wait(for: [done], timeout: 8)
    session.invalidateAndCancel()
    return try XCTUnwrap(result)
  }

  func testUpstreamConnectionIsReused() throws {
    func respond(_ head: String, _ connection: NWConnection) {
      connection.send(
        content: Data(
          "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: keep-alive\r\n\r\nOK".utf8),
        completion: .contentProcessed { error in
          if error == nil {
            StubServer.readHead(connection, buffer: Data(), handler: respond)
          }
        })
    }
    try start(handler: respond)
    XCTAssertEqual(try request("/api/one").1.statusCode, 200)
    XCTAssertEqual(try request("/api/two").1.statusCode, 200)
    XCTAssertEqual(stub.connectionCount, 1)
  }

  func testHandlerTableIsEmptyAfterOneHundredRequests() throws {
    try start { _, connection in
      StubServer.send(
        "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        to: connection)
    }
    for _ in 0..<100 {
      XCTAssertEqual(try request("/api/test").1.statusCode, 200)
    }
    let count = gateway.queue.sync { gateway.proxySession?.handlerCount }
    XCTAssertEqual(count, 0)
  }

  func testPathQueryAndRange() throws {
    let received = expectation(description: "upstream")
    try start(subDirectory: "epg") { head, connection in
      XCTAssertTrue(head.hasPrefix("GET /epg/api/test?a=1%202&b=3 HTTP/1.1"), head)
      XCTAssertTrue(head.lowercased().contains("range: bytes=10-20"), head)
      StubServer.send(
        "HTTP/1.1 206 Partial Content\r\nContent-Length: 3\r\nConnection: close\r\n\r\nabc",
        to: connection)
      received.fulfill()
    }
    let (data, response) = try request("/api/test?a=1%202&b=3", headers: ["Range": "bytes=10-20"])
    XCTAssertEqual(response.statusCode, 206)
    XCTAssertEqual(String(decoding: data, as: UTF8.self), "abc")
    wait(for: [received], timeout: 2)
  }

  /// URLSession が展開した本文に上流の Content-Encoding を残さない
  /// (Simulator の WKWebView で -1015 "decode inflate returned data error" になった実バグの回帰防止)
  func testCompressedResponseIsForwardedDecoded() throws {
    let gzipBody: [UInt8] = [
      0x1f, 0x8b, 0x8, 0x0, 0x0, 0x0, 0x0, 0x0, 0x2, 0xff, 0xcb, 0x48, 0xcd, 0xc9, 0xc9, 0xd7,
      0x4d, 0xaf, 0xca, 0x2c, 0x0, 0x0, 0xa8, 0xae, 0x42, 0x27, 0xa, 0x0, 0x0, 0x0,
    ]
    try start { head, connection in
      // WebView が送った Accept-Encoding (br のみ) はそのまま転送されない
      XCTAssertFalse(head.lowercased().contains("accept-encoding: br\r\n"), head)
      var response = Data(
        "HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: \(gzipBody.count)\r\nConnection: close\r\n\r\n"
          .utf8)
      response.append(contentsOf: gzipBody)
      connection.send(
        content: response, completion: .contentProcessed { _ in connection.cancel() })
    }
    let (data, response) = try request("/api/zip", headers: ["Accept-Encoding": "br"])
    XCTAssertNil(response.value(forHTTPHeaderField: "Content-Encoding"))
    XCTAssertEqual(String(decoding: data, as: UTF8.self), "hello-gzip")
  }

  func testPathWithoutSubdirectory() throws {
    try start { head, connection in
      XCTAssertTrue(head.hasPrefix("GET /api/test?q=ok HTTP/1.1"), head)
      StubServer.send(
        "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", to: connection)
    }
    XCTAssertEqual(try request("/api/test?q=ok").1.statusCode, 200)
  }

  func testSecretRequired() throws {
    let notCalled = expectation(description: "no upstream")
    notCalled.isInverted = true
    try start { _, _ in notCalled.fulfill() }
    XCTAssertEqual(try request("/api/test", secret: false).1.statusCode, 403)
    wait(for: [notCalled], timeout: 0.2)
  }

  func testCookiesStayInNativeJar() throws {
    let lock = NSLock()
    var count = 0
    try start { head, connection in
      lock.lock()
      count += 1
      let current = count
      lock.unlock()
      if current == 1 {
        StubServer.send(
          "HTTP/1.1 200 OK\r\nSet-Cookie: session=secret; Path=/; HttpOnly\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
          to: connection)
      } else {
        XCTAssertTrue(head.lowercased().contains("cookie: session=secret"), head)
        XCTAssertFalse(head.contains("epgs_gw="), head)
        StubServer.send(
          "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", to: connection)
      }
    }
    let first = try request("/api/login")
    XCTAssertNil(first.1.value(forHTTPHeaderField: "Set-Cookie"))
    XCTAssertEqual(try request("/api/next").1.statusCode, 200)
  }

  func testCookiesAreIsolatedBetweenProfiles() throws {
    let lock = NSLock()
    var count = 0
    try start { head, connection in
      lock.lock()
      count += 1
      let current = count
      lock.unlock()
      if current == 1 {
        StubServer.send(
          "HTTP/1.1 200 OK\r\nSet-Cookie: session=one; Path=/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
          to: connection)
      } else {
        XCTAssertFalse(head.lowercased().contains("session=one"), head)
        StubServer.send(
          "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", to: connection)
      }
    }
    XCTAssertEqual(try request("/api/login").1.statusCode, 200)
    let first = gateway!
    let profile = try ServerProfile(
      id: "another-profile", externalURL: "http://127.0.0.1:\(stub.port)")
    gateway = try Gateway(profile: profile, assetsDirectory: assets)
    let ready = expectation(description: "second gateway ready")
    gateway.start { result in
      if case .failure(let error) = result { XCTFail("\(error)") }
      ready.fulfill()
    }
    wait(for: [ready], timeout: 5)
    XCTAssertEqual(try request("/api/next").1.statusCode, 200)
    first.stop()
  }

  func testClientDisconnectCancelsUpstream() throws {
    let disconnected = expectation(description: "upstream sees disconnect")
    let first = expectation(description: "client received stream")
    try start { _, connection in
      let body = String(repeating: "a", count: 65536)
      StubServer.send(
        "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n10000\r\n" + body + "\r\n",
        to: connection, close: false)
      connection.receive(minimumIncompleteLength: 1, maximumLength: 1024) { _, _, complete, error in
        if complete || error != nil { disconnected.fulfill() }
      }
    }
    let connection = NWConnection(
      host: "127.0.0.1", port: NWEndpoint.Port(rawValue: gateway.port)!, using: .tcp)
    let queue = DispatchQueue(label: "gateway.tests.disconnect")
    let request =
      "GET /api/stream HTTP/1.1\r\nHost: localhost\r\nX-EPGS-Gateway-Secret: \(gateway.secret)\r\nConnection: close\r\n\r\n"
    func receive() {
      connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) {
        data, _, complete, error in
        if let data, data.contains(0x61) {
          first.fulfill()
          connection.cancel()
        } else if !complete && error == nil {
          receive()
        }
      }
    }
    connection.stateUpdateHandler = { state in
      if case .ready = state {
        connection.send(
          content: Data(request.utf8), completion: .contentProcessed { _ in receive() })
      }
    }
    connection.start(queue: queue)
    wait(for: [first, disconnected], timeout: 10, enforceOrder: true)
  }

  func testTrafficCountersClassifyResponseBodies() throws {
    try start { _, connection in
      StubServer.send(
        "HTTP/1.1 200 OK\r\nContent-Length: 3\r\nConnection: close\r\n\r\nabc", to: connection)
    }
    for path in [
      "/api/streams/live/1/aac?bitrate=128", "/api/streams/live/1/m2ts",
      "/streamfiles/1.ts", "/api/version",
    ] {
      XCTAssertEqual(try request(path).0.count, 3)
    }
    let done = expectation(description: "stats")
    gateway.getTrafficStats { stats in
      XCTAssertEqual(stats.audioBytes, 3)
      XCTAssertEqual(stats.videoBytes, 6)
      XCTAssertEqual(stats.otherBytes, 3)
      done.fulfill()
    }
    wait(for: [done], timeout: 2)
  }

  func testDisconnectVideoStreamsCancelsUpstream() throws {
    let received = expectation(description: "upstream connected")
    let disconnected = expectation(description: "upstream cancelled")
    try start { _, connection in
      StubServer.send(
        "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n",
        to: connection, close: false)
      received.fulfill()
      connection.receive(minimumIncompleteLength: 1, maximumLength: 1024) { _, _, complete, error in
        if complete || error != nil { disconnected.fulfill() }
      }
    }
    var request = URLRequest(
      url: URL(string: "http://127.0.0.1:\(gateway.port)/api/streams/live/1/m2ts")!)
    request.setValue(gateway.secret, forHTTPHeaderField: "X-EPGS-Gateway-Secret")
    let task = URLSession.shared.dataTask(with: request)
    task.resume()
    wait(for: [received], timeout: 5)
    gateway.disconnectVideoStreams()
    wait(for: [disconnected], timeout: 5)
    task.cancel()
  }

  func testExternalRedirectNotFollowed() throws {
    try start { _, connection in
      StubServer.send(
        "HTTP/1.1 302 Found\r\nLocation: https://example.com/elsewhere\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        to: connection)
    }
    let response = try request("/api/redirect").1
    XCTAssertEqual(response.statusCode, 302)
    XCTAssertEqual(response.value(forHTTPHeaderField: "Location"), "https://example.com/elsewhere")
  }

  func testCloudflareRedirectRequiresAuthentication() throws {
    try start { _, connection in
      StubServer.send(
        "HTTP/1.1 302 Found\r\nLocation: https://team.cloudflareaccess.com/login\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        to: connection)
    }
    let (data, response) = try request("/api/redirect")
    XCTAssertEqual(response.statusCode, 401)
    XCTAssertEqual(String(decoding: data, as: UTF8.self), "{\"gatewayError\":\"authRequired\"}")
  }

  func testChunkedResponseStreamsBeforeUpstreamCompletes() throws {
    let firstDelivered = DispatchSemaphore(value: 0)
    let first = expectation(description: "first chunk delivered")
    let finished = expectation(description: "final chunk delivered")
    try start { _, connection in
      StubServer.send(
        "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n10000\r\n"
          + String(repeating: "a", count: 65531) + "first\r\n",
        to: connection, close: false)
      DispatchQueue.global().async {
        if firstDelivered.wait(timeout: .now() + 5) == .success {
          StubServer.send("6\r\nsecond\r\n0\r\n\r\n", to: connection, close: false)
        } else {
          connection.cancel()
        }
      }
    }
    let connection = NWConnection(
      host: "127.0.0.1", port: NWEndpoint.Port(rawValue: gateway.port)!, using: .tcp)
    let queue = DispatchQueue(label: "gateway.tests.streaming")
    let request =
      "GET /api/stream HTTP/1.1\r\nHost: localhost\r\nX-EPGS-Gateway-Secret: \(gateway.secret)\r\nConnection: close\r\n\r\n"
    var received = Data()
    var gotFirst = false
    func receive() {
      connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) {
        data, _, complete, error in
        received.append(data ?? Data())
        let text = String(decoding: received, as: UTF8.self)
        if text.contains("first") && !gotFirst {
          gotFirst = true
          first.fulfill()
          firstDelivered.signal()
        }
        if text.contains("second") {
          finished.fulfill()
          connection.cancel()
        } else if !complete && error == nil {
          receive()
        }
      }
    }
    connection.stateUpdateHandler = { state in
      if case .ready = state {
        connection.send(
          content: Data(request.utf8), completion: .contentProcessed { _ in receive() })
      }
    }
    connection.start(queue: queue)
    wait(for: [first, finished], timeout: 8, enforceOrder: true)
  }

  func testWebSocketBidirectionalRawRelay() throws {
    let finished = expectation(description: "websocket echoed")
    try start(subDirectory: "epg") { head, connection in
      XCTAssertTrue(head.hasPrefix("GET /epg/socket.io/?transport=websocket HTTP/1.1"), head)
      XCTAssertTrue(head.lowercased().contains("upgrade: websocket"), head)
      StubServer.send(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
        to: connection, close: false)
      connection.receive(minimumIncompleteLength: 1, maximumLength: 1024) { data, _, _, _ in
        if let data {
          connection.send(content: data, completion: .contentProcessed { _ in })
        }
      }
    }
    let connection = NWConnection(
      host: "127.0.0.1", port: NWEndpoint.Port(rawValue: gateway.port)!, using: .tcp)
    let queue = DispatchQueue(label: "gateway.tests.websocket")
    let request =
      "GET /socket.io/?transport=websocket HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nX-EPGS-Gateway-Secret: \(gateway.secret)\r\n\r\n"
    var received = Data()
    var upgraded = false
    func receive() {
      connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) {
        data, _, complete, error in
        received.append(data ?? Data())
        if !upgraded && received.range(of: Data("\r\n\r\n".utf8)) != nil {
          upgraded = true
          XCTAssertTrue(String(decoding: received, as: UTF8.self).contains("101"))
          received.removeAll()
          connection.send(content: Data("hello".utf8), completion: .contentProcessed { _ in })
        } else if upgraded && String(decoding: received, as: UTF8.self).contains("hello") {
          finished.fulfill()
          connection.cancel()
          return
        }
        if !complete && error == nil { receive() }
      }
    }
    connection.stateUpdateHandler = { state in
      if case .ready = state {
        connection.send(
          content: Data(request.utf8), completion: .contentProcessed { _ in receive() })
      }
    }
    connection.start(queue: queue)
    wait(for: [finished], timeout: 8)
  }

  func testChunkedPostBodyIsForwarded() throws {
    let upstream = expectation(description: "decoded body reaches upstream")
    let response = expectation(description: "response reaches client")
    try start { head, connection in
      XCTAssertTrue(head.hasPrefix("POST /api/upload HTTP/1.1"), head)
      Self.readStubBody(head: head, connection: connection, expectedLength: 9) { body in
        XCTAssertEqual(String(decoding: body, as: UTF8.self), "Wikipedia")
        upstream.fulfill()
        StubServer.send(
          "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK", to: connection)
      }
    }
    let connection = NWConnection(
      host: "127.0.0.1", port: NWEndpoint.Port(rawValue: gateway.port)!, using: .tcp)
    let queue = DispatchQueue(label: "gateway.tests.chunked-upload")
    let request =
      "POST /api/upload HTTP/1.1\r\nHost: localhost\r\nX-EPGS-Gateway-Secret: \(gateway.secret)\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n4\r\nWiki\r\n5\r\npedia\r\n0\r\n\r\n"
    var received = Data()
    func receive() {
      connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) {
        data, _, complete, error in
        received.append(data ?? Data())
        if String(decoding: received, as: UTF8.self).contains("OK") {
          response.fulfill()
          connection.cancel()
        } else if !complete && error == nil {
          receive()
        }
      }
    }
    connection.stateUpdateHandler = { state in
      if case .ready = state {
        connection.send(
          content: Data(request.utf8), completion: .contentProcessed { _ in receive() })
      }
    }
    connection.start(queue: queue)
    wait(for: [upstream, response], timeout: 8)
  }

  func testLargePostBodyIsForwarded() throws {
    let body = Data(repeating: 0x5a, count: 33 * 1024 * 1024)
    let upstream = expectation(description: "large body reaches upstream")
    try start { head, connection in
      Self.readStubBody(head: head, connection: connection, expectedLength: body.count) {
        received in
        XCTAssertEqual(received, body)
        upstream.fulfill()
        StubServer.send(
          "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", to: connection)
      }
    }
    var request = URLRequest(url: URL(string: "http://127.0.0.1:\(gateway.port)/api/upload")!)
    request.httpMethod = "POST"
    request.httpBody = body
    request.setValue(gateway.secret, forHTTPHeaderField: "X-EPGS-Gateway-Secret")
    let completed = expectation(description: "large upload completed")
    URLSession.shared.dataTask(with: request) { _, result, error in
      XCTAssertNil(error)
      XCTAssertEqual((result as? HTTPURLResponse)?.statusCode, 200)
      completed.fulfill()
    }.resume()
    wait(for: [upstream, completed], timeout: 60)
  }

  func testLargeChunkedPostBodyIsForwarded() throws {
    let size = 33 * 1024 * 1024
    let body = Data(repeating: 0x5a, count: size)
    let upstream = expectation(description: "large chunked body reaches upstream")
    let response = expectation(description: "large chunked upload completed")
    try start { head, connection in
      Self.readStubBody(head: head, connection: connection, expectedLength: size) { received in
        XCTAssertEqual(received, body)
        upstream.fulfill()
        StubServer.send(
          "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK", to: connection)
      }
    }
    let connection = NWConnection(
      host: "127.0.0.1", port: NWEndpoint.Port(rawValue: gateway.port)!, using: .tcp)
    let queue = DispatchQueue(label: "gateway.tests.large-chunked-upload")
    let head =
      "POST /api/upload HTTP/1.1\r\nHost: localhost\r\nX-EPGS-Gateway-Secret: \(gateway.secret)\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n"
    var request = Data(head.utf8)
    for _ in 0..<33 {
      request.append(Data("100000\r\n".utf8))
      request.append(body.prefix(1024 * 1024))
      request.append(Data("\r\n".utf8))
    }
    request.append(Data("0\r\n\r\n".utf8))
    var received = Data()
    func receive() {
      connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) {
        data, _, complete, error in
        received.append(data ?? Data())
        if String(decoding: received, as: UTF8.self).contains("OK") {
          response.fulfill()
          connection.cancel()
        } else if !complete && error == nil {
          receive()
        }
      }
    }
    connection.stateUpdateHandler = { state in
      if case .ready = state {
        connection.send(content: request, completion: .contentProcessed { _ in receive() })
      }
    }
    connection.start(queue: queue)
    wait(for: [upstream, response], timeout: 60)
  }

  private static func readStubBody(
    head: String, connection: NWConnection, expectedLength: Int,
    completion: @escaping (Data) -> Void
  ) {
    let initial: Data
    if let range = head.range(of: "\r\n\r\n") {
      initial = Data(head[range.upperBound...].utf8)
    } else {
      initial = Data()
    }
    func receive(_ accumulated: Data) {
      if accumulated.count >= expectedLength {
        completion(accumulated.prefix(expectedLength))
        return
      }
      connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, done, error in
        var next = accumulated
        next.append(data ?? Data())
        if !done && error == nil { receive(next) }
      }
    }
    receive(initial)
  }

  func testPlaintextValidationAndAuthorizationConflict() throws {
    XCTAssertTrue(isAllowedServerURL("https://example.com", hasCredentials: true))
    XCTAssertFalse(isAllowedServerURL("http://example.com", hasCredentials: true))
    XCTAssertTrue(isAllowedServerURL("http://192.168.1.3", hasCredentials: true))
    XCTAssertTrue(isAllowedServerURL("http://example.com", hasCredentials: false))
    XCTAssertFalse(isAllowedServerURL("https://user:pass@example.com"))
    XCTAssertFalse(isAllowedServerURL("http://10.bad.1.2.3", hasCredentials: true))
    XCTAssertTrue(isAllowedServerURL("http://100.64.0.1:8888", hasCredentials: true))
    XCTAssertTrue(isAllowedServerURL("http://host.tail1234.ts.net:8888", hasCredentials: true))
    XCTAssertFalse(isAllowedServerURL("http://100.128.0.1", hasCredentials: true))
    for value in ["100.100.1.2:8888", "192.168.1.10:8888", "nas:8888", "host.tail1234.ts.net:8888"]
    {
      XCTAssertEqual(defaultScheme(for: value), "http", value)
    }
    for value in ["epg.example.com", "host.tail1234.ts.net", "8.8.8.8"] {
      XCTAssertEqual(defaultScheme(for: value), "https", value)
    }
    XCTAssertThrowsError(
      try ServerProfile(
        id: "a", externalURL: "https://example.com",
        authProviders: [
          BasicAuth(user: "u", password: "p"),
          CustomHeader(name: "Authorization", value: "Bearer a"),
        ]))
  }
}

final class TrafficCategoryTests: XCTestCase {
  func testClassifiesRecordedVideoAndMetadata() {
    XCTAssertEqual(TrafficCategory(target: "/api/videos/42").isVideo, true)
    XCTAssertEqual(TrafficCategory(target: "/api/videos/42?Range=bytes%3D0-100").isVideo, true)
    XCTAssertEqual(TrafficCategory(target: "/epg/api/videos/42/original").isVideo, true)
    XCTAssertEqual(TrafficCategory(target: "/epg/streamfiles/42.ts").isVideo, true)
    XCTAssertEqual(
      TrafficCategory(target: "/epg/api/videos/42/offline?profile=original-mpeg2").isVideo, true)
    XCTAssertEqual(TrafficCategory(target: "/api/videos/42/chapters").isVideo, false)
    XCTAssertEqual(TrafficCategory(target: "/api/videos/42/audio-tracks").isVideo, false)
    XCTAssertEqual(TrafficCategory(target: "/api/videos/42/thumbnail").isVideo, false)
  }

  func testClassifiesStreams() {
    XCTAssertEqual(TrafficCategory(target: "/epg/api/streams/live/1/aac?bitrate=128").isAudio, true)
    XCTAssertEqual(TrafficCategory(target: "/epg/api/streams/recorded/2/hls").isVideo, true)
    XCTAssertEqual(TrafficCategory(target: "/api/channels").isOther, true)
    XCTAssertEqual(TrafficCategory(target: "/api/streams").isOther, true)
    XCTAssertEqual(TrafficCategory(target: "/api/streams?isHalfWidth=true").isOther, true)
  }
}

extension TrafficCategory {
  fileprivate var isVideo: Bool {
    if case .video = self { return true }
    return false
  }
  fileprivate var isAudio: Bool {
    if case .audio = self { return true }
    return false
  }
  fileprivate var isOther: Bool {
    if case .other = self { return true }
    return false
  }
}

final class NoRedirect: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}
