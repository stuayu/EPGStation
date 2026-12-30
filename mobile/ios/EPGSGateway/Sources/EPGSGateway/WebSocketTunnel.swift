import Foundation
import Network

extension ConnectionHandler {
  func websocket(_ head: HTTPRequestHead, url: URL) {
    guard let host = url.host else {
      reply(502, "Bad Gateway", "")
      return
    }
    let secure = url.scheme?.lowercased() == "https"
    let port = NWEndpoint.Port(rawValue: UInt16(url.port ?? (secure ? 443 : 80)))!
    let parameters =
      secure
      ? NWParameters(tls: NWProtocolTLS.Options(), tcp: NWProtocolTCP.Options()) : NWParameters.tcp
    let remote = NWConnection(host: NWEndpoint.Host(host), port: port, using: parameters)
    upstreamConnection = remote
    remote.stateUpdateHandler = { state in
      switch state {
      case .ready:
        AppLog.shared.add(.debug, "gateway", "websocket upstream ready \(url.path)")
        let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        let path = components?.percentEncodedPath ?? ""
        var target = path.isEmpty ? "/" : path
        if let query = components?.percentEncodedQuery { target += "?" + query }
        var request =
          "\(head.method) \(target) HTTP/1.1\r\nHost: \(host)\(url.port.map { ":\($0)" } ?? "")\r\n"
        let auth = self.gateway.authHeaders()
        let excluded =
          [
            "host", "cookie", "x-epgs-gateway-secret", "authorization", "cf-access-client-id",
            "cf-access-client-secret",
          ] + auth.keys.map { $0.lowercased() }
        for (name, value) in head.headers where !excluded.contains(name.lowercased()) {
          request += "\(name): \(value)\r\n"
        }
        for (name, value) in auth { request += "\(name): \(value)\r\n" }
        if let cookies = self.gateway.config.httpCookieStorage?.cookies(for: url), !cookies.isEmpty
        {
          request +=
            "Cookie: " + cookies.map { "\($0.name)=\($0.value)" }.joined(separator: "; ") + "\r\n"
        }
        request += "\r\n"
        remote.send(
          content: Data(request.utf8) + self.buffer,
          completion: .contentProcessed { error in if error != nil { self.close() } })
        self.relay(from: remote, to: self.connection)
        self.relay(from: self.connection, to: remote)
      case .failed(let error):
        AppLog.shared.add(
          .warn, "gateway",
          "websocket upstream failed \(url.path) \((error as NSError).domain)/\((error as NSError).code)"
        )
        self.close()
      case .cancelled: self.close()
      default: break
      }
    }
    remote.start(queue: gateway.queue)
  }
  func relay(from source: NWConnection, to destination: NWConnection) {
    source.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, complete, error in
      if let data, !data.isEmpty {
        destination.send(
          content: data,
          completion: .contentProcessed { sendError in
            if sendError != nil || complete || error != nil {
              self.close()
            } else {
              self.relay(from: source, to: destination)
            }
          })
      } else if complete || error != nil {
        self.close()
      } else {
        self.relay(from: source, to: destination)
      }
    }
  }
}
