import Capacitor
import EPGSGateway
import UIKit

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?
  private var gateway: Gateway?
  private let store = ProfileStore()
  private let networkMonitor = NetworkChangeMonitor()
  /// 再ログイン案内を最後に出した時刻。短時間の重複を抑える
  private var lastAuthAlert: Date?

  func scene(
    _ scene: UIScene, willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene else {
      return
    }
    window = UIWindow(windowScene: windowScene)
    #if DEBUG
      // 開発用: `simctl launch ... -EPGSDevExternalURL https://...` で一覧画面を飛ばして接続する
      // (Simulator では設定画面へ文字入力できないため)。Release ビルドには含まれない
      if let devURL = UserDefaults.standard.string(forKey: "EPGSDevExternalURL") {
        var profile = ((try? store.loadList())?.selected) ?? SavedProfile()
        // 保存済みの接続先の指紋やポートを開発用の URL で書き換えないよう、別 id にする
        profile.id = UUID().uuidString
        profile.externalURL = devURL
        profile.subDirectory = UserDefaults.standard.string(forKey: "EPGSDevSubDirectory") ?? ""
        connect(profile)
        window?.makeKeyAndVisible()
        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
        return
      }
    #endif
    do {
      if let selected = try store.loadList().selected {
        connect(selected)
      } else {
        showProfiles(message: nil)
      }
    } catch {
      showProfiles(message: "保存された接続先を読み込めませんでした。")
    }
    window?.makeKeyAndVisible()
    SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
  }

  /// 接続先の一覧を表示する。接続中の画面を閉じる操作は、選択中の接続先があるときだけ出す
  /// - Parameter message: 開いたときに出す案内 (無ければ nil)
  private func showProfiles(message: String?) {
    networkMonitor.stop()
    let canClose = (try? store.loadList().selected) != nil
    let list = ProfileListViewController(
      store: store, canClose: canClose, message: message,
      onConnect: { [weak self] profile in
        self?.connect(profile)
      },
      onClose: { [weak self] in
        guard let self = self, let selected = (try? self.store.loadList())?.selected else {
          return
        }
        self.connect(selected)
      })
    window?.rootViewController = UINavigationController(rootViewController: list)
  }

  /// 接続先でゲートウェイを起動し、成功したら Web UI を表示する
  /// - Parameter saved: 接続する保存済みプロファイル
  private func connect(_ saved: SavedProfile) {
    networkMonitor.stop()
    do {
      var auth: [AuthProvider] = []
      if !saved.cfID.isEmpty {
        auth.append(CloudflareAccessServiceToken(id: saved.cfID, secret: saved.cfSecret))
      }
      if !saved.username.isEmpty {
        auth.append(BasicAuth(user: saved.username, password: saved.password))
      }
      let profile = try ServerProfile(
        id: saved.id, externalURL: saved.externalURL, subDirectory: saved.subDirectory,
        lanURL: saved.lanURL.isEmpty ? nil : saved.lanURL, authProviders: auth,
        expectedFingerprint: saved.fingerprint)
      guard
        let assets = Bundle.main.resourceURL?.appendingPathComponent("public", isDirectory: true)
      else {
        showProfiles(message: "同梱 Web UI が見つかりません。")
        return
      }
      let instance = try Gateway(
        profile: profile, assetsDirectory: assets, preferredPort: saved.port)
      // 保存済みの Cloudflare Access Cookie を上流要求へ付ける (開始前に入れる)
      let restored = saved.cookies.compactMap { $0.httpCookie }
      if !restored.isEmpty {
        instance.importCookies(restored)
      }
      instance.onAuthRequired = { [weak self, weak instance] in
        DispatchQueue.main.async {
          guard let self = self, let instance = instance, self.gateway === instance else {
            return
          }
          self.handleAuthRequired(
            profileID: saved.id, externalURL: saved.externalURL, gateway: instance)
        }
      }
      instance.onFingerprint = { [weak self, weak instance] fingerprint in
        DispatchQueue.main.async {
          guard let self = self, let instance = instance, self.gateway === instance else {
            return
          }
          // 未保存のときだけ保存する。次回以降は expectedFingerprint として LAN の照合に使う
          try? self.store.update(id: saved.id) { profile in
            if profile.fingerprint == nil {
              profile.fingerprint = fingerprint
            }
          }
        }
      }
      gateway?.stop()
      gateway = instance
      instance.start { [weak self, weak instance] result in
        DispatchQueue.main.async {
          guard let self = self, let instance = instance, self.gateway === instance else {
            return
          }
          switch result {
          case .success(let port):
            do {
              try self.store.update(id: saved.id) { profile in
                profile.port = port
              }
            } catch {
              instance.stop()
              self.gateway = nil
              self.showProfiles(message: "ポートを保存できませんでした。")
              return
            }
            self.networkMonitor.start { [weak instance] in
              instance?.reselectUpstream()
            }
            let controller = GatewayViewController(gateway: instance, port: port)
            controller.onSettings = { [weak self, weak instance] in
              instance?.stop()
              self?.gateway = nil
              self?.showProfiles(message: nil)
            }
            // タイトルバーの切り替え。選んだ接続先を保存して、その接続先でゲートウェイを起動し直す
            controller.onSwitchProfile = { [weak self] id in
              guard let self = self else {
                return false
              }
              guard var list = try? self.store.loadList(),
                let target = list.profiles.first(where: { $0.id == id })
              else {
                return false
              }
              list.select(id: id)
              guard (try? self.store.saveList(list)) != nil else {
                return false
              }
              DispatchQueue.main.async { self.connect(target) }
              return true
            }
            // ネイティブのナビゲーションバーは置かない (Web UI のタイトルバーとメニューを覆うため)
            self.window?.rootViewController = controller
          case .failure:
            self.gateway = nil
            self.showProfiles(message: "ゲートウェイを起動できませんでした。")
          }
        }
      }
    } catch {
      showProfiles(message: "接続設定を確認してください。")
    }
  }

  /// Cloudflare Access の再ログインが必要になったときに案内する。30 秒以内の重複は出さない
  private func handleAuthRequired(profileID: String, externalURL: String, gateway instance: Gateway)
  {
    if let last = lastAuthAlert, Date().timeIntervalSince(last) < 30 {
      return
    }
    guard let presenter = topmostViewController() else {
      return
    }
    lastAuthAlert = Date()
    let alert = UIAlertController(
      title: "再ログインが必要です", message: "Cloudflare Access の再ログインが必要です。",
      preferredStyle: .alert)
    alert.addAction(
      UIAlertAction(title: "ログイン画面へ", style: .default) { [weak self] _ in
        self?.presentCloudflareLogin(
          profileID: profileID, externalURL: externalURL, gateway: instance)
      })
    alert.addAction(UIAlertAction(title: "後で", style: .cancel))
    presenter.present(alert, animated: true)
  }

  /// ブラウザログインを開き、得た Cookie を上流要求へ入れて保存する
  private func presentCloudflareLogin(
    profileID: String, externalURL: String, gateway instance: Gateway
  ) {
    guard let presenter = topmostViewController() else {
      return
    }
    CloudflareAccessLogin.present(from: presenter, externalURL: externalURL) {
      [weak self, weak instance] cookies in
      guard let self = self, let instance = instance, self.gateway === instance else {
        return
      }
      instance.importCookies(cookies)
      let stored = cookies.map { StoredCookie($0) }
      try? self.store.update(id: profileID) { profile in
        profile.cookies = stored
      }
    }
  }

  /// 現在前面に出ている画面を返す (modal の重なりをたどる)
  private func topmostViewController() -> UIViewController? {
    var top = window?.rootViewController
    while let presented = top?.presentedViewController {
      top = presented
    }
    return top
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
