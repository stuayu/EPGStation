import Foundation

struct HTTPRequestHead {
  let method: String
  let target: String
  let headers: [(String, String)]
  func header(_ name: String) -> String? {
    headers.first { $0.0.caseInsensitiveCompare(name) == .orderedSame }?.1
  }
  static func parse(_ data: Data) throws -> HTTPRequestHead {
    guard let value = String(data: data, encoding: .isoLatin1) else {
      throw GatewayError.invalidRequest
    }
    let lines = value.components(separatedBy: "\r\n")
    guard lines.count <= 201, lines.allSatisfy({ $0.utf8.count <= 65536 }), let first = lines.first
    else { throw GatewayError.invalidRequest }
    let parts = first.split(separator: " ", omittingEmptySubsequences: false)
    guard parts.count == 3, parts[1].hasPrefix("/"), !parts[1].hasPrefix("//"),
      parts[2] == "HTTP/1.1" || parts[2] == "HTTP/1.0"
    else { throw GatewayError.invalidRequest }
    var headers: [(String, String)] = []
    for line in lines.dropFirst() where !line.isEmpty {
      guard let colon = line.firstIndex(of: ":"), colon != line.startIndex else {
        throw GatewayError.invalidRequest
      }
      headers.append(
        (
          String(line[..<colon]).trimmingCharacters(in: .whitespaces),
          String(line[line.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
        ))
    }
    for name in ["content-length", "transfer-encoding", "host"] {
      guard headers.filter({ $0.0.lowercased() == name }).count <= 1 else {
        throw GatewayError.invalidRequest
      }
    }
    return HTTPRequestHead(method: String(parts[0]), target: String(parts[1]), headers: headers)
  }
}
