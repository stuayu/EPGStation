import Foundation

/// アプリ内ログ画面 (設定 > アプリのログ) に出すログのリングバッファ。
/// 端末を Mac につながなくても、再生の不具合の調査に使えるよう、ゲートウェイと映像プレイヤーの要点を残す。
/// メモリ上だけに持つ (アプリの再起動で消える)。認証値・Cookie・トークンは `redact` で伏せてから保存する。
public final class AppLog {
  public static let shared = AppLog()

  /// 保持する最大行数。超えたら古い行から捨てる
  public static let capacity = 2000
  /// 1 行の最大文字数
  static let messageMax = 1000

  public enum Level: String {
    case debug, info, warn, error
  }

  private struct Entry {
    let time: Double
    let category: String
    let level: Level
    let message: String
  }

  private let lock = NSLock()
  private var entries: [Entry] = []

  /// 1 行足す。どのスレッドから呼んでもよい
  public func add(_ level: Level, _ category: String, _ message: String) {
    let entry = Entry(
      time: Date().timeIntervalSince1970 * 1000, category: category, level: level,
      message: String(AppLog.redact(message).prefix(AppLog.messageMax)))
    lock.lock()
    entries.append(entry)
    if entries.count > AppLog.capacity { entries.removeFirst(entries.count - AppLog.capacity) }
    lock.unlock()
  }

  /// JS へ返す形 (`time` は epoch ミリ秒)。古い順
  public func snapshot() -> [[String: Any]] {
    lock.lock()
    let copy = entries
    lock.unlock()
    return copy.map {
      ["time": $0.time, "category": $0.category, "level": $0.level.rawValue, "message": $0.message]
    }
  }

  public func clear() {
    lock.lock()
    entries.removeAll()
    lock.unlock()
  }

  private static let patterns: [(NSRegularExpression, String)] = {
    let rules: [(String, String)] = [
      ("(epgs_gw=)[^;\\s\"']+", "$1***"),
      (
        "(authorization|cookie|set-cookie|x-epgs-gateway-secret|cf-access-client-(?:id|secret))([\"']?\\s*[:=]\\s*)[^\\r\\n]*",
        "$1$2***"
      ),
      ("([?&\\s](?:token|secret|password|apikey|api_key|access_token)=)[^&\\s\"']+", "$1***"),
      ("(bearer\\s+)[A-Za-z0-9._~+/=-]+", "$1***"),
    ]
    return rules.compactMap { pattern, template in
      (try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive])).map {
        ($0, template)
      }
    }
  }()

  /// 秘密になりうる値を伏せる (JS の `redactLogText` と同じ規則)
  static func redact(_ text: String) -> String {
    var result = text
    for (regex, template) in patterns {
      result = regex.stringByReplacingMatches(
        in: result, options: [], range: NSRange(result.startIndex..., in: result),
        withTemplate: template)
    }
    return result
  }
}
