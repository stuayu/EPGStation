import Foundation

extension ConnectionHandler {
  func serveStatic(_ head: HTTPRequestHead) -> Bool {
    guard head.method == "GET" || head.method == "HEAD" else { return false }
    var path = String(head.target.split(separator: "?", maxSplits: 1).first ?? "")
    if path == "/" { path = "/index.html" }
    guard !path.contains("%"), !path.split(separator: "/").contains(".."),
      !path.split(separator: "/").contains(".")
    else { return false }
    let url = gateway.assetsDirectory.appendingPathComponent(String(path.dropFirst()))
    guard let data = try? Data(contentsOf: url) else { return false }
    let mime: [String: String] = [
      "html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8",
      "css": "text/css; charset=utf-8", "json": "application/json", "png": "image/png",
      "svg": "image/svg+xml", "wasm": "application/wasm", "jpg": "image/jpeg",
    ]
    let type = mime[url.pathExtension.lowercased()] ?? "application/octet-stream"
    send(
      Data(
        "HTTP/1.1 200 OK\r\nContent-Type: \(type)\r\nContent-Length: \(data.count)\r\nConnection: close\r\n\r\n"
          .utf8) + (head.method == "HEAD" ? Data() : data), end: true)
    return true
  }
}
