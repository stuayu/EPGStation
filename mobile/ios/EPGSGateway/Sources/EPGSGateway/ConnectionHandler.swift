import Foundation
import Network

final class ConnectionHandler: NSObject {
  let gateway: Gateway
  let connection: NWConnection
  let id: UUID
  var buffer = Data()
  var task: URLSessionDataTask?
  var trafficCategory = TrafficCategory.other
  var finished = false
  /// HLS の診断対象として記録中か (`HLSDiagnostics`)
  var diagnosed = false
  /// 要求の開始時刻とラベル (HLS 以外の失敗・遅い要求のログ用。クエリは含めない)
  var requestStartedAt = Date()
  var requestLabel = ""
  var responseReplaced = false
  var responseStarted = false
  var pending = 0
  var suspended = false
  var upstreamConnection: NWConnection?
  var uploadURL: URL?
  var uploadFile: FileHandle?
  var uploadRemaining = 0
  var chunkState = ChunkState.header
  var trailerCount = 0
  init(gateway: Gateway, connection: NWConnection, id: UUID) {
    self.gateway = gateway
    self.connection = connection
    self.id = id
  }
  func start() {
    connection.stateUpdateHandler = { state in
      if case .failed = state { self.close() }
      if case .cancelled = state { self.close() }
    }
    connection.start(queue: gateway.queue)
    readHead()
  }
  func readHead() {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) {
      data, _, complete, error in
      if let data { self.buffer.append(data) }
      if let range = self.buffer.range(of: Data("\r\n\r\n".utf8)) {
        do {
          let head = try HTTPRequestHead.parse(self.buffer.subdata(in: 0..<range.lowerBound))
          self.trafficCategory = TrafficCategory(target: head.target)
          self.buffer.removeSubrange(0..<range.upperBound)
          guard self.gateway.authorized(head) else {
            self.reply(403, "Forbidden", "")
            return
          }
          if let encoding = head.header("Transfer-Encoding") {
            guard encoding.lowercased() == "chunked", head.header("Content-Length") == nil else {
              self.reply(400, "Bad Request", "")
              return
            }
            self.readChunkedBody(head)
          } else {
            let length = Int(head.header("Content-Length") ?? "0") ?? -1
            guard length >= 0 else {
              self.reply(400, "Bad Request", "")
              return
            }
            if length > 1024 * 1024 {
              self.readLargeBody(head, length: length)
            } else {
              self.readBody(head, length: length)
            }
          }
        } catch { self.reply(400, "Bad Request", "") }
      } else if complete || error != nil || self.buffer.count > 13_200_000 {
        self.close()
      } else {
        self.readHead()
      }
    }
  }
  func readBody(_ head: HTTPRequestHead, length: Int) {
    if buffer.count >= length {
      let body = buffer.prefix(length)
      buffer.removeSubrange(0..<length)
      dispatch(head, body: Data(body))
      return
    }
    connection.receive(minimumIncompleteLength: 1, maximumLength: min(65536, length - buffer.count))
    { data, _, complete, error in
      if let data { self.buffer.append(data) }
      if complete || error != nil { self.close() } else { self.readBody(head, length: length) }
    }
  }
  func dispatch(_ head: HTTPRequestHead, body: Data) {
    if head.header("Upgrade")?.lowercased() != "websocket" && serveStatic(head) { return }
    DispatchQueue.global().async {
      _ = self.gateway.selection.wait(timeout: .now() + 2)
      self.gateway.queue.async { self.forward(head, body: body) }
    }
  }
  func readLargeBody(_ head: HTTPRequestHead, length: Int) {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(
      "epgs-upload-" + UUID().uuidString)
    guard
      FileManager.default.createFile(
        atPath: url.path, contents: nil, attributes: [.posixPermissions: 0o600]),
      let file = try? FileHandle(forWritingTo: url)
    else {
      reply(500, "Internal Server Error", "")
      return
    }
    uploadURL = url
    uploadFile = file
    uploadRemaining = length
    consumeLargeBody(head)
  }
  func consumeLargeBody(_ head: HTTPRequestHead) {
    do {
      let count = min(buffer.count, uploadRemaining)
      if count > 0 {
        try uploadFile?.write(contentsOf: buffer.prefix(count))
        buffer = Data(buffer.dropFirst(count))
        uploadRemaining -= count
      }
      if uploadRemaining == 0 {
        try uploadFile?.close()
        uploadFile = nil
        dispatch(head, body: Data())
        return
      }
    } catch {
      close()
      return
    }
    connection.receive(minimumIncompleteLength: 1, maximumLength: min(65536, uploadRemaining)) {
      data, _, complete, error in
      if let data { self.buffer.append(data) }
      if complete || error != nil { self.close() } else { self.consumeLargeBody(head) }
    }
  }
  func readChunkedBody(_ head: HTTPRequestHead) {
    if uploadFile == nil {
      let url = FileManager.default.temporaryDirectory.appendingPathComponent(
        "epgs-upload-" + UUID().uuidString)
      guard
        FileManager.default.createFile(
          atPath: url.path, contents: nil, attributes: [.posixPermissions: 0o600]),
        let file = try? FileHandle(forWritingTo: url)
      else {
        reply(500, "Internal Server Error", "")
        return
      }
      uploadURL = url
      uploadFile = file
    }
    do {
      if try consumeChunks() {
        try uploadFile?.close()
        uploadFile = nil
        dispatch(head, body: Data())
        return
      }
    } catch {
      reply(400, "Bad Request", "")
      return
    }
    connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) {
      data, _, complete, error in
      if let data { self.buffer.append(data) }
      if complete || error != nil { self.close() } else { self.readChunkedBody(head) }
    }
  }
  func reply(_ code: Int, _ reason: String, _ body: String, type: String = "text/plain") {
    let data = Data(body.utf8)
    send(
      Data(
        "HTTP/1.1 \(code) \(reason)\r\nContent-Type: \(type)\r\nContent-Length: \(data.count)\r\nConnection: close\r\n\r\n"
          .utf8) + data, end: true)
  }
  func send(_ data: Data, end: Bool = false) {
    guard !finished else { return }
    connection.send(
      content: data,
      completion: .contentProcessed { error in if end || error != nil { self.close() } })
  }
  func close() {
    guard !finished else { return }
    finished = true
    if diagnosed {
      HLSDiagnostics.shared.end(id: id, outcome: "closed-by-client")
      diagnosed = false
    }
    task?.cancel()
    try? uploadFile?.close()
    if let uploadURL { try? FileManager.default.removeItem(at: uploadURL) }
    upstreamConnection?.cancel()
    connection.cancel()
    gateway.sessions.removeValue(forKey: id)
  }
}
