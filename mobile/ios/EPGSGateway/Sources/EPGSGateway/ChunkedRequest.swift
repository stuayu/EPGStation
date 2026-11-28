import Foundation

enum ChunkState {
  case header
  case body(Int)
  case terminator
  case trailers
}

extension ConnectionHandler {
  func chunkLine() throws -> String? {
    guard let range = buffer.range(of: Data("\r\n".utf8)) else {
      if buffer.count > 65536 { throw GatewayError.invalidRequest }
      return nil
    }
    guard range.lowerBound <= 65536,
      let line = String(data: buffer.prefix(range.lowerBound), encoding: .isoLatin1)
    else { throw GatewayError.invalidRequest }
    buffer = Data(buffer.dropFirst(range.upperBound))
    return line
  }
  func consumeChunks() throws -> Bool {
    while true {
      switch chunkState {
      case .header:
        guard let line = try chunkLine() else { return false }
        let value = line.split(separator: ";", maxSplits: 1, omittingEmptySubsequences: false)[0]
          .trimmingCharacters(in: .whitespaces)
        guard !value.isEmpty, value.allSatisfy({ $0.isASCII && $0.isHexDigit }),
          let size = Int(value, radix: 16)
        else { throw GatewayError.invalidRequest }
        chunkState = size == 0 ? .trailers : .body(size)
      case .body(let remaining):
        guard !buffer.isEmpty else { return false }
        let count = min(remaining, buffer.count)
        try uploadFile?.write(contentsOf: buffer.prefix(count))
        buffer = Data(buffer.dropFirst(count))
        chunkState = count == remaining ? .terminator : .body(remaining - count)
      case .terminator:
        guard buffer.count >= 2 else { return false }
        guard buffer.prefix(2) == Data("\r\n".utf8) else { throw GatewayError.invalidRequest }
        buffer = Data(buffer.dropFirst(2))
        chunkState = .header
      case .trailers:
        guard let line = try chunkLine() else { return false }
        if line.isEmpty { return true }
        trailerCount += 1
        guard trailerCount <= 200, line.contains(":") else { throw GatewayError.invalidRequest }
      }
    }
  }
}
