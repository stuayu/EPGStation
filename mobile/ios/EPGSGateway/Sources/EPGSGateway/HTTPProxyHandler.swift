import Foundation

extension ConnectionHandler {
  func forward(_ head: HTTPRequestHead, body: Data) {
    guard !finished else { return }
    guard let url = gateway.mapURL(gateway.upstream, head.target) else {
      reply(502, "Bad Gateway", "")
      return
    }
    if head.header("Upgrade")?.lowercased() == "websocket" {
      websocket(head, url: url)
      return
    }
    var request = URLRequest(url: url)
    request.httpMethod = head.method
    if !body.isEmpty { request.httpBody = body }
    let auth = gateway.authHeaders()
    let excluded =
      [
        "host", "connection", "proxy-connection", "transfer-encoding", "content-length", "cookie",
        // URLSession は Accept-Encoding を自分で付けて応答を必ず展開する。WebView の値を転送すると
        // 展開済みの本文に Content-Encoding だけが残り、WebKit が -1015 (decode error) で失敗する
        "accept-encoding",
        "x-epgs-gateway-secret", "authorization", "cf-access-client-id", "cf-access-client-secret",
      ] + auth.keys.map { $0.lowercased() }
    for (key, value) in head.headers where !excluded.contains(key.lowercased()) {
      request.addValue(value, forHTTPHeaderField: key)
    }
    for (name, value) in auth {
      request.setValue(value, forHTTPHeaderField: name)
    }
    if gateway.proxySession == nil {
      gateway.proxySession = ProxySession(configuration: gateway.config)
    }
    requestStartedAt = Date()
    requestLabel =
      "\(head.method) \(head.target.split(separator: "?").first.map(String.init) ?? head.target)"
    if HLSDiagnostics.isTarget(head.target) {
      diagnosed = true
      HLSDiagnostics.shared.begin(
        id: id, method: head.method, target: head.target, agent: head.header("User-Agent"))
    }
    task = gateway.proxySession?.makeTask(request: request, uploadURL: uploadURL, handler: self)
    task?.resume()
    watchDisconnect()
  }
  func watchDisconnect() {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 1) { _, _, complete, error in
      if complete || error != nil { self.close() } else { self.watchDisconnect() }
    }
  }
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) { completionHandler(nil) }
  func urlSession(
    _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    gateway.queue.async {
      guard let response = response as? HTTPURLResponse else {
        self.responseReplaced = true
        completionHandler(.cancel)
        self.reply(502, "Bad Gateway", "")
        return
      }
      let location = response.value(forHTTPHeaderField: "Location")
      let destination = location.flatMap { URL(string: $0, relativeTo: response.url)?.absoluteURL }
      if (300..<400).contains(response.statusCode),
        destination?.host?.lowercased().hasSuffix(".cloudflareaccess.com") == true
      {
        self.responseReplaced = true
        completionHandler(.cancel)
        self.reply(
          401, "Unauthorized", "{\"gatewayError\":\"authRequired\"}", type: "application/json")
        AppLog.shared.add(.warn, "gateway", "auth required (Cloudflare Access redirect)")
        self.gateway.onAuthRequired?()
        return
      }
      self.responseStarted = true
      if self.diagnosed {
        HLSDiagnostics.shared.responded(id: self.id, status: response.statusCode)
      }
      var header =
        "HTTP/1.1 \(response.statusCode) \(HTTPURLResponse.localizedString(forStatusCode: response.statusCode))\r\n"
      for (key, value) in response.allHeaderFields {
        let name = String(describing: key)
        // content-encoding: URLSession が展開済みの本文を返すため落とす (上の accept-encoding 参照)
        if ["set-cookie", "connection", "transfer-encoding", "content-length", "content-encoding"]
          .contains(name.lowercased())
        {
          continue
        }
        var text = String(describing: value)
        if name.lowercased() == "location", let dest = destination,
          let base = URL(string: self.gateway.upstream), dest.scheme == base.scheme,
          dest.host == base.host,
          (dest.port ?? (dest.scheme == "https" ? 443 : 80))
            == (base.port ?? (base.scheme == "https" ? 443 : 80))
        {
          let prefix =
            "/"
            + self.gateway.profile.subDirectory.trimmingCharacters(
              in: CharacterSet(charactersIn: "/"))
          let components = URLComponents(url: dest, resolvingAgainstBaseURL: false)
          var path = components?.percentEncodedPath ?? "/"
          if prefix != "/", path == prefix || path.hasPrefix(prefix + "/") {
            path = String(path.dropFirst(prefix.count))
            if path.isEmpty { path = "/" }
          }
          text =
            "http://127.0.0.1:\(self.gateway.port)\(path)"
            + (components?.percentEncodedQuery.map { "?" + $0 } ?? "")
        }
        header += "\(name): \(text)\r\n"
      }
      header += "Connection: close\r\n\r\n"
      self.send(Data(header.utf8))
      completionHandler(.allow)
    }
  }
  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    gateway.queue.async {
      guard !self.finished else { return }
      self.pending += data.count
      if self.pending > 524288 && !self.suspended {
        dataTask.suspend()
        self.suspended = true
      }
      self.connection.send(
        content: data,
        completion: .contentProcessed { error in
          self.pending -= data.count
          if error == nil && !self.finished {
            self.gateway.countBytes(data.count, category: self.trafficCategory)
          }
          if self.suspended && self.pending < 262144 {
            dataTask.resume()
            self.suspended = false
          }
          if error != nil { self.close() }
        })
    }
  }
  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    gateway.queue.async {
      // HLS 以外の要求の失敗・遅い要求も残す (HLS は HLSDiagnostics が別に残す)
      if !self.diagnosed {
        let elapsed = Date().timeIntervalSince(self.requestStartedAt)
        if let error = error, (error as NSError).code != NSURLErrorCancelled {
          AppLog.shared.add(
            .warn, "gateway",
            "request failed \(self.requestLabel) \((error as NSError).domain)/\((error as NSError).code) \(Int(elapsed * 1000))ms"
          )
        } else if elapsed > 5 {
          AppLog.shared.add(
            .warn, "gateway", "slow request \(self.requestLabel) \(Int(elapsed * 1000))ms")
        }
      }
      if self.diagnosed {
        let outcome = error.map { "error(\(($0 as NSError).code))" } ?? "ok"
        HLSDiagnostics.shared.end(id: self.id, outcome: outcome)
        self.diagnosed = false
      }
      if !self.responseReplaced {
        if !self.responseStarted && error != nil {
          self.reply(502, "Bad Gateway", "")
        } else {
          self.send(Data(), end: true)
        }
      }
    }
  }
}

// URLSession は gateway ごとに共有し、taskIdentifier で要求先を振り分ける。
final class ProxySession: NSObject, URLSessionDataDelegate, URLSessionTaskDelegate {
  private let lock = NSLock()
  private var handlers: [Int: ConnectionHandler] = [:]
  private var session: URLSession!

  init(configuration: URLSessionConfiguration) {
    super.init()
    session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
  }

  var handlerCount: Int {
    lock.lock()
    defer { lock.unlock() }
    return handlers.count
  }

  func makeTask(request: URLRequest, uploadURL: URL?, handler: ConnectionHandler)
    -> URLSessionDataTask
  {
    let task: URLSessionDataTask
    if let uploadURL {
      task = session.uploadTask(with: request, fromFile: uploadURL)
    } else {
      task = session.dataTask(with: request)
    }
    lock.lock()
    handlers[task.taskIdentifier] = handler
    lock.unlock()
    return task
  }

  func invalidate() {
    session.invalidateAndCancel()
  }

  private func handler(for task: URLSessionTask, remove: Bool = false) -> ConnectionHandler? {
    lock.lock()
    defer { lock.unlock() }
    if remove {
      return handlers.removeValue(forKey: task.taskIdentifier)
    }
    return handlers[task.taskIdentifier]
  }

  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    guard let handler = handler(for: task) else {
      completionHandler(nil)
      return
    }
    handler.urlSession(
      session, task: task, willPerformHTTPRedirection: response, newRequest: request,
      completionHandler: completionHandler)
  }

  func urlSession(
    _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    guard let handler = handler(for: dataTask) else {
      completionHandler(.cancel)
      return
    }
    handler.urlSession(
      session, dataTask: dataTask, didReceive: response, completionHandler: completionHandler)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    handler(for: dataTask)?.urlSession(session, dataTask: dataTask, didReceive: data)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    handler(for: task, remove: true)?.urlSession(session, task: task, didCompleteWithError: error)
  }
}
