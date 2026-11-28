import Capacitor
import UIKit

/// Web UI から呼ぶアプリ本体の機能 (`client/src/platform/EpgsApp.ts` が対応する)。
/// 接続先の一覧画面を開く。実際の画面遷移は `GatewayViewController` の設定画面と同じ経路を使う
@objc(EpgsApp)
final class EpgsAppPlugin: CAPInstancePlugin, CAPBridgedPlugin {
  let identifier = "EpgsApp"
  let jsName = "EpgsApp"
  let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "openConnectionSettings", returnType: CAPPluginReturnPromise)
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
}
