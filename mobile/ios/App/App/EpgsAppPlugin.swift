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
    CAPPluginMethod(name: "getConnectionProfiles", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "selectConnectionProfile", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getLogs", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "clearLogs", returnType: CAPPluginReturnPromise),
  ]

  private let onOpenConnectionSettings: () -> Void
  private let onSwitchProfile: (String) -> Bool
  private let store = ProfileStore()

  /// - Parameters:
  ///   - onOpenConnectionSettings: 接続先の一覧を開くときに呼ぶ (main キューで実行される)
  ///   - onSwitchProfile: 接続先を切り替えるときに呼ぶ (main キューで実行される)。成功したら true
  init(onOpenConnectionSettings: @escaping () -> Void, onSwitchProfile: @escaping (String) -> Bool)
  {
    self.onOpenConnectionSettings = onOpenConnectionSettings
    self.onSwitchProfile = onSwitchProfile
    super.init()
  }

  /// 登録済みの接続先を返す (タイトルバーの切り替えに使う)。認証情報・Cookie は返さない。読めなければ空
  /// - Parameter call: Capacitor の呼び出し。`profiles` (id / name / url / selected) を返す
  @objc func getConnectionProfiles(_ call: CAPPluginCall) {
    guard let list = try? store.loadList() else {
      call.resolve(["profiles": [[String: Any]]()])
      return
    }
    let profiles: [[String: Any]] = list.profiles.map { profile in
      let sub = profile.subDirectory.trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
      return [
        "id": profile.id,
        "name": profile.name,
        "url": profile.externalURL + (sub.isEmpty ? "" : "/\(sub)"),
        "selected": profile.id == list.selectedID,
      ]
    }
    call.resolve(["profiles": profiles])
  }

  /// 接続先を切り替える。成功すると、その接続先でアプリ本体の画面が作り直される
  /// - Parameter call: Capacitor の呼び出し。`id` (切り替える接続先の id)
  @objc func selectConnectionProfile(_ call: CAPPluginCall) {
    guard let id = call.getString("id"), !id.isEmpty else {
      call.reject("Invalid request")
      return
    }
    DispatchQueue.main.async {
      if self.onSwitchProfile(id) {
        call.resolve()
      } else {
        call.reject("Profile not found")
      }
    }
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
