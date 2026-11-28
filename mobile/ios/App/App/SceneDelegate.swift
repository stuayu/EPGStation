import Capacitor
import EPGSGateway
import UIKit

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?
  private var gateway: Gateway?
  private let store = ProfileStore()

  func scene(
    _ scene: UIScene, willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene else {
      return
    }
    window = UIWindow(windowScene: windowScene)
    #if DEBUG
      // 開発用: `simctl launch ... -EPGSDevExternalURL https://...` で設定画面を飛ばして接続する
      // (Simulator では設定画面へ文字入力できないため)。Release ビルドには含まれない
      if let devURL = UserDefaults.standard.string(forKey: "EPGSDevExternalURL") {
        var profile = (try? store.load()) ?? SavedProfile()
        profile.externalURL = devURL
        profile.subDirectory = UserDefaults.standard.string(forKey: "EPGSDevSubDirectory") ?? ""
        connect(profile)
        window?.makeKeyAndVisible()
        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
        return
      }
    #endif
    do {
      if let profile = try store.load() {
        connect(profile)
      } else {
        showSettings(SavedProfile())
      }
    } catch {
      showSettings(SavedProfile())
    }
    window?.makeKeyAndVisible()
    SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
  }

  private func showSettings(_ profile: SavedProfile, message: String? = nil) {
    let settings = SettingsViewController(profile: profile) { [weak self] saved in
      self?.connect(saved)
    }
    window?.rootViewController = settings
    if let message = message {
      DispatchQueue.main.async {
        let alert = UIAlertController(title: "接続エラー", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        settings.present(alert, animated: true)
      }
    }
  }

  private func connect(_ saved: SavedProfile) {
    do {
      var auth: [AuthProvider] = []
      if !saved.cfID.isEmpty {
        auth.append(CloudflareAccessServiceToken(id: saved.cfID, secret: saved.cfSecret))
      }
      if !saved.username.isEmpty {
        auth.append(BasicAuth(user: saved.username, password: saved.password))
      }
      let profile = try ServerProfile(
        id: "default", externalURL: saved.externalURL, subDirectory: saved.subDirectory,
        lanURL: saved.lanURL.isEmpty ? nil : saved.lanURL, authProviders: auth)
      guard
        let assets = Bundle.main.resourceURL?.appendingPathComponent("public", isDirectory: true)
      else {
        showSettings(saved, message: "同梱 Web UI が見つかりません。")
        return
      }
      let instance = try Gateway(
        profile: profile, assetsDirectory: assets, preferredPort: saved.port)
      gateway?.stop()
      gateway = instance
      instance.start { [weak self] result in
        DispatchQueue.main.async {
          guard let self = self else {
            return
          }
          switch result {
          case .success(let port):
            var updated = saved
            updated.port = port
            do {
              try self.store.save(updated)
              let controller = GatewayViewController(gateway: instance, port: port)
              controller.onSettings = { [weak self] in
                instance.stop()
                self?.showSettings(updated)
              }
              // ネイティブのナビゲーションバーは置かない (Web UI のタイトルバーとメニューを覆うため)
              self.window?.rootViewController = controller
            } catch {
              instance.stop()
              self.showSettings(saved, message: "ポートを保存できませんでした。")
            }
          case .failure:
            self.showSettings(saved, message: "ゲートウェイを起動できませんでした。")
          }
        }
      }
    } catch {
      showSettings(saved, message: "接続設定を確認してください。")
    }
  }

  func sceneDidEnterBackground(_ scene: UIScene) {
    (window?.rootViewController as? GatewayViewController)?.backgroundAudio?.enterBackground()
  }

  func sceneWillEnterForeground(_ scene: UIScene) {
    (window?.rootViewController as? GatewayViewController)?.backgroundAudio?.enterForeground()
  }

  func scene(_ scene: UIScene, openURLContexts urlContexts: Set<UIOpenURLContext>) {
    SceneDelegateProxy.shared.scene(scene, openURLContexts: urlContexts)
  }

  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    SceneDelegateProxy.shared.scene(scene, continue: userActivity)
  }
}
