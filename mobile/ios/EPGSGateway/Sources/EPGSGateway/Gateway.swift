import Foundation
import Network

public struct GatewayTrafficStats {
  public fileprivate(set) var videoBytes: UInt64 = 0
  public fileprivate(set) var audioBytes: UInt64 = 0
  public fileprivate(set) var otherBytes: UInt64 = 0
}

enum TrafficCategory {
  case video, audio, other

  init(target: String) {
    let path = String(target.prefix { $0 != "?" })
    if path.hasPrefix("/api/streams/") && path.hasSuffix("/aac") {
      self = .audio
    } else if path.hasPrefix("/api/streams/") || path.hasPrefix("/streamfiles/") {
      self = .video
    } else {
      self = .other
    }
  }
}

public final class Gateway {
  let profile: ServerProfile
  let assetsDirectory: URL
  let preferredPort: UInt16
  let queue = DispatchQueue(label: "epgs.gateway")
  var listener: NWListener?
  var upstream: String
  var selection = DispatchGroup()
  var sessions: [UUID: ConnectionHandler] = [:]
  var proxySession: ProxySession?
  private var trafficStats = GatewayTrafficStats()
  public private(set) var port: UInt16 = 0
  public let secret: String
  lazy var config: URLSessionConfiguration = {
    let c = URLSessionConfiguration.ephemeral
    c.timeoutIntervalForRequest = 120
    return c
  }()
  public init(profile: ServerProfile, assetsDirectory: URL, preferredPort: UInt16 = 0) throws {
    self.profile = profile
    self.assetsDirectory = assetsDirectory
    self.preferredPort = preferredPort
    self.upstream = profile.externalURL
    var rng = SystemRandomNumberGenerator()
    self.secret = (0..<32).map { _ in String(format: "%02x", UInt8.random(in: 0...255, using: &rng))
    }.joined()
  }
  public func start(completion: @escaping (Result<UInt16, Error>) -> Void) {
    selectUpstream()
    queue.async {
      self.startListener(port: self.preferredPort, fallback: true, completion: completion)
    }
  }
  private func startListener(
    port: UInt16, fallback: Bool, completion: @escaping (Result<UInt16, Error>) -> Void
  ) {
    do {
      let parameters = NWParameters.tcp
      parameters.requiredLocalEndpoint = .hostPort(
        host: "127.0.0.1", port: NWEndpoint.Port(rawValue: port) ?? .any)
      let listener = try NWListener(using: parameters)
      self.listener = listener
      var reported = false
      listener.stateUpdateHandler = { state in
        switch state {
        case .ready:
          guard !reported else { return }
          reported = true
          self.port = listener.port?.rawValue ?? 0
          completion(.success(self.port))
        case .failed(let error):
          guard !reported else { return }
          reported = true
          listener.cancel()
          if fallback && port != 0 {
            self.startListener(port: 0, fallback: false, completion: completion)
          } else {
            completion(.failure(error))
          }
        default: break
        }
      }
      listener.newConnectionHandler = { connection in
        let id = UUID()
        let handler = ConnectionHandler(gateway: self, connection: connection, id: id)
        self.sessions[id] = handler
        handler.start()
      }
      listener.start(queue: queue)
    } catch { completion(.failure(error)) }
  }
  public func stop() {
    queue.async {
      self.listener?.cancel()
      for session in Array(self.sessions.values) {
        session.close()
      }
      self.sessions.removeAll()
      self.proxySession?.invalidate()
      self.proxySession = nil
    }
  }
  public func disconnectVideoStreams() {
    queue.async {
      for session in Array(self.sessions.values) where session.trafficCategory == .video {
        session.close()
      }
    }
  }
  public func getTrafficStats(completion: @escaping (GatewayTrafficStats) -> Void) {
    queue.async { completion(self.trafficStats) }
  }
  func countBytes(_ count: Int, category: TrafficCategory) {
    switch category {
    case .video: trafficStats.videoBytes += UInt64(count)
    case .audio: trafficStats.audioBytes += UInt64(count)
    case .other: trafficStats.otherBytes += UInt64(count)
    }
  }
  func mapURL(_ base: String, _ target: String) -> URL? {
    let sub = profile.subDirectory.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    return URL(
      string: base.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/"
        + (sub.isEmpty ? "" : sub + "/") + String(target.dropFirst()))
  }
  func authHeaders() -> [String: String] {
    var result: [String: String] = [:]
    for provider in profile.authProviders {
      provider.apply(to: &result)
    }
    return result
  }
  private func selectUpstream() {
    guard let lan = profile.lanURL, let url = mapURL(lan, "/api/version") else { return }
    selection.enter()
    var request = URLRequest(url: url, timeoutInterval: 1.5)
    for (name, value) in authHeaders() {
      request.setValue(value, forHTTPHeaderField: name)
    }
    let probeConfig = URLSessionConfiguration.ephemeral
    probeConfig.timeoutIntervalForResource = 1.5
    let probe = URLSession(
      configuration: probeConfig, delegate: NoRedirectDelegate(), delegateQueue: nil)
    probe.dataTask(with: request) { _, response, _ in
      probe.finishTasksAndInvalidate()
      self.queue.async {
        if let r = response as? HTTPURLResponse, (200..<300).contains(r.statusCode) {
          self.upstream = lan
        }
        self.selection.leave()
      }
    }.resume()
  }
  func authorized(_ head: HTTPRequestHead) -> Bool {
    let cookie = head.header("Cookie")?.split(separator: ";").map {
      $0.trimmingCharacters(in: .whitespaces)
    }.first { $0.hasPrefix("epgs_gw=") }.map { String($0.dropFirst(8)) }
    return constantEqual(head.header("X-EPGS-Gateway-Secret"), secret)
      || constantEqual(cookie, secret)
  }
}

func constantEqual(_ lhs: String?, _ rhs: String) -> Bool {
  let a = Array((lhs ?? "").utf8)
  let b = Array(rhs.utf8)
  var diff = a.count ^ b.count
  for i in 0..<max(a.count, b.count) {
    diff |= Int((i < a.count ? a[i] : 0) ^ (i < b.count ? b[i] : 0))
  }
  return diff == 0
}

private final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}
