import Capacitor
import EPGSGateway
import UIKit

/// Web UI から呼ぶアプリ本体の機能 (`client/src/platform/EpgsApp.ts` が対応する)。
/// 接続先の一覧画面を開く。実際の画面遷移は `GatewayViewController` の設定画面と同じ経路を使う
@objc(EpgsApp)
final class EpgsAppPlugin: CAPInstancePlugin, CAPBridgedPlugin {
  let identifier = "EpgsApp"
  let jsName = "EpgsApp"
  let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "openConnectionSettings", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getLogs", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "clearLogs", returnType: CAPPluginReturnPromise),
  ]

  private let onOpenConnectionSettings: () -> Void

  /// - Parameter onOpenConnectionSettings: 接続先の一覧を開くときに呼ぶ (main キューで実行される)
  init(onOpenConnectionSettings: @escaping () -> Void) {
    self.onOpenConnectionSettings = onOpenConnectionSettings
    super.init()
  }

  /// 接続先の一覧を開く。画面遷移の後に resolve する
  /// - Parameter call: Capacitor の呼び出し
  @objc func openConnectionSettings(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      self.onOpenConnectionSettings()
      call.resolve()
    }
  }

  /// アプリ内ログ (設定 > アプリのログ) 用に、ネイティブ側のログと端末情報を返す
  /// - Parameter call: Capacitor の呼び出し。`entries` (古い順)、`appVersion`、`os`、`device` を返す
  @objc func getLogs(_ call: CAPPluginCall) {
    let info = Bundle.main.infoDictionary
    let version = info?["CFBundleShortVersionString"] as? String ?? "-"
    let build = info?["CFBundleVersion"] as? String ?? "-"
    call.resolve([
      "entries": AppLog.shared.snapshot(),
      "appVersion": "\(version) (\(build))",
      "os": "\(UIDevice.current.systemName) \(UIDevice.current.systemVersion)",
      "device": UIDevice.current.model,
    ])
  }

  /// ネイティブ側のログを消す
  @objc func clearLogs(_ call: CAPPluginCall) {
    AppLog.shared.clear()
    call.resolve()
  }
}
