import Darwin
import Foundation

public protocol AuthProvider {
  var authorization: Bool { get }
  func apply(to headers: inout [String: String])
}

public struct CloudflareAccessServiceToken: AuthProvider {
  let id: String
  let secret: String
  public init(id: String, secret: String) {
    self.id = id
    self.secret = secret
  }
  public var authorization: Bool { false }
  public func apply(to headers: inout [String: String]) {
    headers["CF-Access-Client-Id"] = id
    headers["CF-Access-Client-Secret"] = secret
  }
}

public struct BasicAuth: AuthProvider {
  let user: String
  let password: String
  public init(user: String, password: String) {
    self.user = user
    self.password = password
  }
  public var authorization: Bool { true }
  public func apply(to headers: inout [String: String]) {
    headers["Authorization"] = "Basic " + Data("\(user):\(password)".utf8).base64EncodedString()
  }
}

public struct CustomHeader: AuthProvider {
  let name: String
  let value: String
  public init(name: String, value: String) {
    self.name = name
    self.value = value
  }
  public var authorization: Bool { name.lowercased() == "authorization" }
  public func apply(to headers: inout [String: String]) { headers[name] = value }
}

public struct ServerProfile {
  public let id: String
  public let externalURL: String
  public let subDirectory: String
  public let lanURL: String?
  public let authProviders: [AuthProvider]
  /// 登録時に得たサーバ指紋 (`serverFingerprint`)。指定時は LAN の指紋が一致したときだけ LAN を採用する
  public let expectedFingerprint: String?
  public init(
    id: String, externalURL: String, subDirectory: String = "", lanURL: String? = nil,
    authProviders: [AuthProvider] = [], expectedFingerprint: String? = nil
  ) throws {
    guard authProviders.filter(\.authorization).count <= 1 else {
      throw GatewayError.invalidConfiguration
    }
    self.id = id
    self.externalURL = externalURL
    self.subDirectory = subDirectory
    self.lanURL = lanURL
    self.authProviders = authProviders
    self.expectedFingerprint = expectedFingerprint
  }
}

public enum GatewayError: Error { case invalidConfiguration, invalidRequest, listenerFailed }

public func isAllowedServerURL(_ value: String, hasCredentials: Bool = false) -> Bool {
  guard let c = URLComponents(string: value), let scheme = c.scheme?.lowercased(),
    let host = c.host?.lowercased(), !host.isEmpty, c.user == nil, c.password == nil,
    c.query == nil, c.fragment == nil
  else { return false }
  if scheme == "https" { return true }
  guard scheme == "http" else { return false }
  if !hasCredentials { return true }
  return host.hasSuffix(".ts.net") || isLocalHost(host)
}

/// スキーム省略時に補う値。LAN と Tailscale の直接接続は http、それ以外は https
public func defaultScheme(for value: String) -> String {
  guard let c = URLComponents(string: "http://\(value)"), let host = c.host?.lowercased(),
    !host.isEmpty
  else { return "https" }
  // ts.net はポート指定があれば EPGStation へ直接、無ければ tailscale serve (https) とみなす
  if host.hasSuffix(".ts.net") { return c.port == nil || c.port == 443 ? "https" : "http" }
  let singleLabel = !host.contains(".") && !host.contains(":")
  return singleLabel || isLocalHost(host) ? "http" : "https"
}

private func isLocalHost(_ host: String) -> Bool {
  if host == "localhost" || host == "127.0.0.1" || host.hasSuffix(".local") { return true }
  let address = host.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
  if address.contains(":") {
    var bytes = in6_addr()
    guard address.withCString({ inet_pton(AF_INET6, $0, &bytes) }) == 1 else { return false }
    return withUnsafeBytes(of: bytes) { data in
      let values = Array(data)
      return values.dropLast().allSatisfy { $0 == 0 } && values.last == 1
        || values[0] & 0xfe == 0xfc || values[0] == 0xfe && values[1] & 0xc0 == 0x80
    }
  }
  let pieces = host.split(separator: ".", omittingEmptySubsequences: false)
  guard pieces.count == 4,
    pieces.allSatisfy({
      !$0.isEmpty && $0.count <= 3 && $0.allSatisfy { $0.isASCII && $0.isNumber }
        && UInt8($0) != nil
    })
  else { return false }
  let parts = pieces.compactMap { UInt8($0) }
  return parts[0] == 10 || (parts[0] == 172 && (16...31).contains(parts[1]))
    || (parts[0] == 192 && parts[1] == 168) || (parts[0] == 169 && parts[1] == 254)
    || parts[0] == 127
    // Tailscale (CGNAT 100.64.0.0/10)
    || (parts[0] == 100 && (64...127).contains(parts[1]))
}
