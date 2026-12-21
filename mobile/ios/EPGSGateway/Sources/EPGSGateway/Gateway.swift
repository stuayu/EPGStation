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
    let segments = String(target.prefix { $0 != "?" }).split(separator: "/").map(String.init)
    let apiIndex = segments.firstIndex(of: "api")
    let apiResource = apiIndex.flatMap {
      segments.indices.contains($0 + 1) ? segments[$0 + 1] : nil
    }
    if apiResource == "streams" && segments.last == "aac" {
      self = .audio
    } else if let apiIndex, apiResource == "streams", segments.count > apiIndex + 2 {
      self = .video
    } else if let apiIndex, apiResource == "videos",
      segments.count == apiIndex + 3
        || (segments.count == apiIndex + 4 && ["original", "offline"].contains(segments.last!))
    {
      self = .video
    } else if segments.contains("streamfiles") {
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
  /// 上流へ送る要求と上流からの Set-Cookie の保管先。プロファイル専用の Cookie 保管庫を持つ
  let config: URLSessionConfiguration
  /// CF Access ログインへのリダイレクトを検出したときに呼ぶ。`gateway.queue` 上で呼ばれるため、
  /// 利用側は別キューへ渡すこと。`start` より前に設定する
  public var onAuthRequired: (() -> Void)?
  /// 接続先確定後に上流の指紋 (`serverFingerprint`) を通知する。`gateway.queue` 上で呼ばれる。
  /// 設定されている場合だけ `/api/channels` を一度取得する。`start` より前に設定する
  public var onFingerprint: ((String) -> Void)?
  public init(profile: ServerProfile, assetsDirectory: URL, preferredPort: UInt16 = 0) throws {
    self.profile = profile
    self.assetsDirectory = assetsDirectory
    self.preferredPort = preferredPort
    self.upstream = profile.externalURL
    let c = URLSessionConfiguration.ephemeral
    c.timeoutIntervalForRequest = 120
    self.config = c
    var rng = SystemRandomNumberGenerator()
    self.secret = (0..<32).map { _ in String(format: "%02x", UInt8.random(in: 0...255, using: &rng))
    }.joined()
  }
  /// 上流を選び直す。LAN の疎通 (指紋指定時は指紋も) を確認し直す。確認中の要求は最大 2 秒待つ
  public func reselectUpstream() {
    queue.async { self.selectUpstream() }
  }
  /// 認証用 WebView で得た Cookie をプロファイル専用の Cookie 保管庫へ入れる。以後の上流要求に付く
  public func importCookies(_ cookies: [HTTPCookie]) {
    for cookie in cookies {
      config.httpCookieStorage?.setCookie(cookie)
    }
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
          AppLog.shared.add(.info, "gateway", "listener ready port=\(self.port)")
          completion(.success(self.port))
        case .failed(let error):
          AppLog.shared.add(
            .error, "gateway",
            "listener failed \((error as NSError).domain)/\((error as NSError).code)")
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
  /// 上流を選ぶ。LAN が応答し (指紋指定時は指紋も一致し) た場合だけ LAN を採用する。
  /// 呼び出しは start の呼び出しスレッドまたは queue のどちらでもよい
  private func selectUpstream() {
    guard let lan = profile.lanURL else {
      queue.async {
        self.upstream = self.profile.externalURL
        self.reportFingerprint(base: self.upstream)
      }
      return
    }
    selection.enter()
    probeLAN(lan) { adopted in
      self.queue.async {
        self.upstream = adopted ? lan : self.profile.externalURL
        AppLog.shared.add(.info, "gateway", "upstream selected=\(adopted ? "lan" : "external")")
        self.selection.leave()
        self.reportFingerprint(base: self.upstream)
      }
    }
  }
  /// LAN の `/api/version` が成功し、指紋指定時は `/api/channels` の指紋も一致するかを確かめる
  private func probeLAN(_ lan: String, completion: @escaping (Bool) -> Void) {
    let session = makeProbeSession(resourceTimeout: 1.5)
    let outcome = ProbeOutcome()
    let group = DispatchGroup()
    group.enter()
    fetchBody(session, base: lan, path: "/api/version", timeout: 1.5) { data in
      outcome.record(data != nil)
      group.leave()
    }
    if let expected = profile.expectedFingerprint {
      group.enter()
      fetchBody(session, base: lan, path: "/api/channels", timeout: 1.5) { data in
        outcome.record(data.flatMap { serverFingerprint(channelsJSON: $0) } == expected)
        group.leave()
      }
    }
    group.notify(queue: DispatchQueue.global()) {
      session.finishTasksAndInvalidate()
      completion(outcome.passed)
    }
  }
  /// 接続先確定後に `/api/channels` の指紋を取り、`onFingerprint` へ渡す。失敗は無視する
  private func reportFingerprint(base: String) {
    guard onFingerprint != nil else { return }
    let session = makeProbeSession(resourceTimeout: 10)
    fetchBody(session, base: base, path: "/api/channels", timeout: 10) { data in
      session.finishTasksAndInvalidate()
      guard let data, let fingerprint = serverFingerprint(channelsJSON: data) else { return }
      self.queue.async { self.onFingerprint?(fingerprint) }
    }
  }
  /// 上流確認用の Session。Set-Cookie は保存せず、送信には Cookie 保管庫を使う
  private func makeProbeSession(resourceTimeout: TimeInterval) -> URLSession {
    let probeConfig = URLSessionConfiguration.ephemeral
    probeConfig.timeoutIntervalForResource = resourceTimeout
    probeConfig.httpCookieStorage = config.httpCookieStorage
    probeConfig.httpShouldSetCookies = false
    return URLSession(
      configuration: probeConfig, delegate: NoRedirectDelegate(), delegateQueue: nil)
  }
  /// `base` 配下の `path` を取得し、2xx の本文だけを返す。失敗時は nil
  private func fetchBody(
    _ session: URLSession, base: String, path: String, timeout: TimeInterval,
    completion: @escaping (Data?) -> Void
  ) {
    guard let url = mapURL(base, path) else {
      completion(nil)
      return
    }
    var request = URLRequest(url: url, timeoutInterval: timeout)
    for (name, value) in authHeaders() {
      request.setValue(value, forHTTPHeaderField: name)
    }
    session.dataTask(with: request) { data, response, _ in
      guard let r = response as? HTTPURLResponse, (200..<300).contains(r.statusCode) else {
        completion(nil)
        return
      }
      completion(data)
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

/// 複数の確認結果を集め、一つでも失敗していれば不合格にする (ネットワークのコールバックは別スレッドで来る)
private final class ProbeOutcome {
  private let lock = NSLock()
  private var ok = true
  func record(_ passed: Bool) {
    lock.lock()
    defer { lock.unlock() }
    if !passed { ok = false }
  }
  var passed: Bool {
    lock.lock()
    defer { lock.unlock() }
    return ok
  }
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
