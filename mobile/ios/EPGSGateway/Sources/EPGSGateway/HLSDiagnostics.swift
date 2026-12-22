import Foundation
import os

/// HLS の要求 (`/streamfiles/`・`/api/streams`) ごとの開始・応答・完了と所要時間を `os.Logger` へ出す診断。
/// iPad で映像が止まるとき、どの要求が滞っているかを見分けるためのもの。
/// 見るとき: Mac に接続して Console.app で subsystem `epgs.gateway` / category `hls` を絞る、または
/// `log stream --level debug --predicate 'subsystem == "epgs.gateway"'`。
/// 認証値・Cookie・ヘッダーは出さない。出すのは method・パス (クエリを含む。HLS の msn / part の確認用)・状態・時間だけ。
final class HLSDiagnostics {
  static let shared = HLSDiagnostics()
  private let logger = Logger(subsystem: "epgs.gateway", category: "hls")
  private let lock = NSLock()
  private var active: [UUID: (label: String, start: Date)] = [:]
  private var timer: DispatchSourceTimer?

  /// 診断の対象にする要求か
  static func isTarget(_ target: String) -> Bool {
    target.hasPrefix("/streamfiles/") || target.hasPrefix("/api/streams")
  }

  /// 要求の開始を記録する。戻り値は終了時に渡す識別子
  func begin(id: UUID, method: String, target: String, agent: String?) {
    let label = "\(method) \(target)"
    lock.lock()
    active[id] = (label, Date())
    let count = active.count
    lock.unlock()
    let agentName = Self.shortAgent(agent)
    logger.notice(
      "begin \(label, privacy: .public) agent=\(agentName, privacy: .public) active=\(count)")
    AppLog.shared.add(.debug, "hls", "begin \(label) agent=\(agentName) active=\(count)")
    startTimerIfNeeded()
  }

  /// 上流から応答ヘッダーが届いた
  func responded(id: UUID, status: Int) {
    lock.lock()
    let entry = active[id]
    lock.unlock()
    guard let entry else { return }
    let ms = Int(Date().timeIntervalSince(entry.start) * 1000)
    logger.notice("header \(status) \(entry.label, privacy: .public) +\(ms)ms")
    AppLog.shared.add(
      status >= 400 ? .warn : .debug, "hls", "header \(status) \(entry.label) +\(ms)ms")
  }

  /// 要求が終わった (完了・失敗・クライアント切断のいずれか)
  func end(id: UUID, outcome: String) {
    lock.lock()
    let entry = active.removeValue(forKey: id)
    let count = active.count
    lock.unlock()
    guard let entry else { return }
    let ms = Int(Date().timeIntervalSince(entry.start) * 1000)
    logger.notice(
      "end \(outcome, privacy: .public) \(entry.label, privacy: .public) total=\(ms)ms active=\(count)"
    )
    AppLog.shared.add(
      outcome == "ok" ? .debug : .warn, "hls",
      "end \(outcome) \(entry.label) total=\(ms)ms active=\(count)")
  }

  /// 終わっていない要求が 3 秒を超えたら、2 秒ごとに一覧を出す (滞っている要求の特定用)
  private func startTimerIfNeeded() {
    lock.lock()
    defer { lock.unlock() }
    guard timer == nil else { return }
    let source = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
    source.schedule(deadline: .now() + 2, repeating: 2)
    source.setEventHandler { [weak self] in self?.reportStalled() }
    source.resume()
    timer = source
  }

  private func reportStalled() {
    lock.lock()
    let now = Date()
    let slow = active.values.filter { now.timeIntervalSince($0.start) > 3 }
    lock.unlock()
    for entry in slow {
      let ms = Int(now.timeIntervalSince(entry.start) * 1000)
      logger.notice("pending \(entry.label, privacy: .public) age=\(ms)ms")
      AppLog.shared.add(.warn, "hls", "pending \(entry.label) age=\(ms)ms")
    }
  }

  private static func shortAgent(_ agent: String?) -> String {
    guard let agent else { return "-" }
    if agent.hasPrefix("AppleCoreMedia") { return "AVPlayer" }
    if agent.hasPrefix("App/") { return "native" }
    if agent.contains("AppleWebKit") { return "WebView" }
    return "other"
  }
}
