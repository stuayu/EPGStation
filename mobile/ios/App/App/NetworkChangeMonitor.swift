import Foundation
import Network

/// 端末のネットワーク経路の変化を監視し、1 秒の静止後に通知する。
/// 開始直後に届く最初の状態は変化とみなさない
final class NetworkChangeMonitor {
  /// 変化と判定した後、通知までの待ち時間 (秒)
  private static let debounceInterval: TimeInterval = 1.0

  private var monitor: NWPathMonitor?
  private var pending: DispatchWorkItem?
  private var ignoreInitialPath = true

  /// 監視を始める。既に動いていれば止めてから開始する。通知は main キューで呼ぶ
  /// - Parameter onChange: 経路が変わり、デバウンスが済んだときに呼ぶ
  func start(onChange: @escaping () -> Void) {
    stop()
    let monitor = NWPathMonitor()
    ignoreInitialPath = true
    monitor.pathUpdateHandler = { [weak self] _ in
      DispatchQueue.main.async {
        guard let self = self else {
          return
        }
        if self.ignoreInitialPath {
          self.ignoreInitialPath = false
          return
        }
        self.schedule(onChange)
      }
    }
    monitor.start(queue: DispatchQueue(label: "epgs.network.monitor"))
    self.monitor = monitor
  }

  /// 監視を止め、保留中の通知も取り消す
  func stop() {
    monitor?.cancel()
    monitor = nil
    pending?.cancel()
    pending = nil
  }

  /// 連続した変化を 1 回にまとめるため、既存の保留を取り消して待ち直す (main キュー上でのみ呼ぶ)
  private func schedule(_ onChange: @escaping () -> Void) {
    pending?.cancel()
    let work = DispatchWorkItem { [weak self] in
      self?.pending = nil
      onChange()
    }
    pending = work
    DispatchQueue.main.asyncAfter(
      deadline: .now() + NetworkChangeMonitor.debounceInterval, execute: work)
  }

  deinit {
    stop()
  }
}
