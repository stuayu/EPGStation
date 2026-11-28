import Foundation

extension ConnectionHandler {
  func forward(_ head: HTTPRequestHead, body: Data) {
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
    session = URLSession(configuration: gateway.config, delegate: self, delegateQueue: nil)
    if let uploadURL {
      task = session?.uploadTask(with: request, fromFile: uploadURL)
    } else {
      task = session?.dataTask(with: request)
    }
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
        return
      }
      self.responseStarted = true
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
      self.pending += data.count
      if self.pending > 524288 && !self.suspended {
        dataTask.suspend()
        self.suspended = true
      }
      self.connection.send(
        content: data,
        completion: .contentProcessed { error in
          self.pending -= data.count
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
