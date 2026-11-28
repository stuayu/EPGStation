import CryptoKit
import Foundation

/// `/api/channels` の応答からサーバの指紋を求める純粋関数。
/// 各 channel の "id" を数値昇順に並べて改行で連結し、その UTF-8 の SHA-256 を hex 小文字で返す。
/// 配列でない応答、または "id" が数値でない要素がある場合は nil を返す。
public func serverFingerprint(channelsJSON: Data) -> String? {
  guard let channels = try? JSONSerialization.jsonObject(with: channelsJSON) as? [[String: Any]]
  else { return nil }
  var ids: [Int64] = []
  for channel in channels {
    guard let id = channel["id"] as? NSNumber else { return nil }
    ids.append(id.int64Value)
  }
  let text = ids.sorted().map { String($0) }.joined(separator: "\n")
  let digest = SHA256.hash(data: Data(text.utf8))
  return digest.map { String(format: "%02x", $0) }.joined()
}
