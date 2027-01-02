import Capacitor
import EPGSGateway
import UIKit
import WebKit

// Capacitor calls loadWebView from viewDidLoad. Hold that first load until the
// cookie store has completed installation, after the WKWebView exists.
final class CookieGatedWebView: WKWebView {
  private var ready = false
  private var pending: URLRequest?

  override func load(_ request: URLRequest) -> WKNavigation? {
    guard ready else {
      pending = request
      return nil
    }
    return super.load(request)
  }

  func openGate() {
    ready = true
    if let request = pending {
      pending = nil
      _ = super.load(request)
    }
  }
}

/// WebContent プロセス終了からの復帰判定。副作用を持たない純粋関数だけを置く
enum WebContentRecovery {
  /// 連続して落ちたとみなす時間窓 (秒)
  static let windowSeconds: TimeInterval = 60
  /// 時間窓の中でこの回数に達したら hash を引き継がず、トップを開く
  static let hashDropThreshold = 3

  /// 時間窓の外になった記録を捨てる
  static func recentCrashes(_ times: [Date], now: Date) -> [Date] {
    times.filter { now.timeIntervalSince($0) < windowSeconds }
  }

  /// 落ちる直前の hash を引き継ぐかどうか
  static func shouldKeepHash(recentCrashCount: Int) -> Bool {
    recentCrashCount < hashDropThreshold
  }

  /// 再読み込みする URL を決める。gateway (127.0.0.1:port) 上の URL だけを採用し、
  /// hash を落とす場合はトップ (origin + "/") を返す
  static func restoreURL(lastURL: URL?, origin: String, port: Int, keepHash: Bool) -> URL? {
    guard keepHash, let last = lastURL else {
      return URL(string: "\(origin)/")
    }
    guard last.scheme?.lowercased() == "http", last.host == "127.0.0.1", last.port == port else {
      return URL(string: "\(origin)/")
    }
    return last
  }
}

final class NavigationGate: NSObject, WKNavigationDelegate {
  weak var original: WKNavigationDelegate?
  let port: Int
  /// WebContent プロセスが落ちたときに呼ぶ (復帰は GatewayViewController が行う)
  var onContentProcessTerminated: ((WKWebView) -> Void)?

  init(original: WKNavigationDelegate?, port: Int) {
    self.original = original
    self.port = port
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    AppLog.shared.add(.error, "webview", "WebContent process terminated")
    onContentProcessTerminated?(webView)
    original?.webViewWebContentProcessDidTerminate?(webView)
  }

  override func responds(to selector: Selector!) -> Bool {
    super.responds(to: selector) || (original?.responds(to: selector) ?? false)
  }

  override func forwardingTarget(for selector: Selector!) -> Any? {
    if original?.responds(to: selector) == true {
      return original
    }
    return super.forwardingTarget(for: selector)
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    if let url = action.request.url, let scheme = url.scheme?.lowercased(),
      scheme == "http" || scheme == "https"
    {
      if scheme != "http" || url.host != "127.0.0.1" || url.port != port {
        UIApplication.shared.open(url)
        decisionHandler(.cancel)
        return
      }
    }
    if let original = original,
      original.responds(
        to: NSSelectorFromString("webView:decidePolicyForNavigationAction:decisionHandler:"))
    {
      original.webView?(webView, decidePolicyFor: action, decisionHandler: decisionHandler)
    } else {
      decisionHandler(.allow)
    }
  }
}

final class GatewayViewController: CAPBridgeViewController {
  private let gateway: Gateway
  private let origin: String
  private var navigationGate: NavigationGate?
  /// 直近の WebContent プロセス終了時刻 (時間窓内の連続落ち判定に使う)
  private var webContentCrashTimes: [Date] = []
  private static let gatewayCookieName = "epgs_gw"
  private(set) var backgroundAudio: EpgsBackgroundAudio?
  /// 接続先の一覧を開くときに呼ぶ (3 本指の長押しと EpgsApp.openConnectionSettings の両方から使う)
  var onSettings: (() -> Void)?
  /// 接続先を切り替えるときに呼ぶ (Web UI のタイトルバーの切り替えから使う)。成功したら true
  var onSwitchProfile: ((String) -> Bool)?

  /// プレイヤーが全画面か。ステータスバーを隠し、向きを横へ固定する
  private var playerFullscreen = false

  override var prefersStatusBarHidden: Bool { playerFullscreen }
  override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
    playerFullscreen ? .landscape : .allButUpsideDown
  }

  /// 全画面の出入り。入るときは横向きへ回し、出るときは向きの固定を外して縦へ戻す
  func setPlayerFullscreen(_ enabled: Bool) {
    guard playerFullscreen != enabled else { return }
    playerFullscreen = enabled
    setNeedsStatusBarAppearanceUpdate()
    // 向きの変更は iOS 16 以降。それ未満では端末の向きに任せる (バーだけ隠す)
    guard #available(iOS 16.0, *), let scene = view.window?.windowScene else { return }
    setNeedsUpdateOfSupportedInterfaceOrientations()
    let mask: UIInterfaceOrientationMask = enabled ? .landscape : .portrait
    scene.requestGeometryUpdate(.iOS(interfaceOrientations: mask)) { _ in }
  }

  /// セーフエリアの外側に見える WebView の背景色を、黒と端末の背景色で切り替える。
  /// `contentInset: always` のため、この部分は Web 側の CSS では塗れない
  func setLetterboxBlack(_ black: Bool) {
    let color: UIColor = black ? .black : .systemBackground
    webView?.backgroundColor = color
    webView?.scrollView.backgroundColor = color
  }

  init(gateway: Gateway, port: UInt16) {
    self.gateway = gateway
    origin = "http://127.0.0.1:\(port)"
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    // 接続設定は 3 本指の長押しで開く (Web UI の画面を覆わないため。Web UI 側の入口は EpgsApp.openConnectionSettings)
    let gesture = UILongPressGestureRecognizer(target: self, action: #selector(longPressed))
    gesture.numberOfTouchesRequired = 3
    gesture.minimumPressDuration = 1.0
    view.addGestureRecognizer(gesture)
  }

  @objc private func longPressed(_ gesture: UILongPressGestureRecognizer) {
    guard gesture.state == .began else {
      return
    }
    openConnectionSettings()
  }

  /// 接続先の一覧を開く。音声専用再生を止めてから `onSettings` を呼ぶ
  func openConnectionSettings() {
    backgroundAudio?.stop()
    onSettings?()
  }

  /// 接続先を切り替える。音声専用再生を止めてから `onSwitchProfile` を呼ぶ
  /// - Parameter id: 切り替える接続先の id
  /// - Returns: 切り替えを始められたら true
  func switchProfile(id: String) -> Bool {
    backgroundAudio?.stop()
    return onSwitchProfile?(id) ?? false
  }

  override func instanceDescriptor() -> InstanceDescriptor {
    let descriptor = super.instanceDescriptor()
    descriptor.serverURL = origin
    return descriptor
  }

  override func webView(with frame: CGRect, configuration: WKWebViewConfiguration) -> WKWebView {
    CookieGatedWebView(frame: frame, configuration: configuration)
  }

  /// gateway の secret Cookie の有効期間 (秒)
  static let gatewayCookieMaxAge: TimeInterval = 7 * 24 * 60 * 60

  /// gateway の secret Cookie を作る (`capacitorDidLoad` の初回設定と復帰時の再設定で共有する)
  static func gatewayCookie(secret: String) -> HTTPCookie? {
    HTTPCookie(properties: [
      .domain: "127.0.0.1",
      .path: "/",
      .name: gatewayCookieName,
      .value: secret,
      .init("HttpOnly"): "TRUE",
      .init("SameSite"): "Strict",
      // セッション Cookie にしない。Android では、接続先の切り替え中に旧画面の WebView が破棄されたとき
      // セッション Cookie が失われ、以降の要求がすべて 403 になった。値は起動ごとのランダムな秘密値なので、残っても使い回されない
      .expires: Date(timeIntervalSinceNow: gatewayCookieMaxAge),
    ])
  }

  /// WebContent プロセスが落ちたときに、落ちる直前の URL を読み直す。
  /// 時間窓内に閾値以上落ちた場合は hash を引き継がずトップを開く
  private func recoverWebContent(_ webView: WKWebView) {
    let now = Date()
    webContentCrashTimes = WebContentRecovery.recentCrashes(webContentCrashTimes, now: now) + [now]
    let keepHash = WebContentRecovery.shouldKeepHash(recentCrashCount: webContentCrashTimes.count)
    guard
      let target = WebContentRecovery.restoreURL(
        lastURL: webView.url, origin: origin, port: Int(gateway.port), keepHash: keepHash)
    else {
      return
    }
    print(
      "EPGS: WebContent プロセスが終了したため再読み込みします (時間窓内 \(webContentCrashTimes.count) 回, hash 維持: \(keepHash))"
    )
    ensureGatewayCookie(webView) {
      webView.load(URLRequest(url: target))
    }
  }

  /// secret Cookie が WKHTTPCookieStore に残っているか確認し、無ければ設定し直してから `completion` を呼ぶ。
  /// Cookie の値はログに出さない
  private func ensureGatewayCookie(_ webView: WKWebView, completion: @escaping () -> Void) {
    let store = webView.configuration.websiteDataStore.httpCookieStore
    let secret = gateway.secret
    store.getAllCookies { cookies in
      let present = cookies.contains {
        $0.name == GatewayViewController.gatewayCookieName && $0.value == secret
      }
      DispatchQueue.main.async {
        if present {
          completion()
          return
        }
        guard let cookie = GatewayViewController.gatewayCookie(secret: secret) else {
          print("EPGS: gateway Cookie を作れませんでした")
          completion()
          return
        }
        store.setCookie(cookie) {
          completion()
        }
      }
    }
  }

  override func capacitorDidLoad() {
    let audio = EpgsBackgroundAudio(gateway: gateway, origin: origin)
    backgroundAudio = audio
    bridge?.registerPluginInstance(audio)
    bridge?.registerPluginInstance(EpgsShare())
    bridge?.registerPluginInstance(
      EpgsAppPlugin(
        onOpenConnectionSettings: { [weak self] in self?.openConnectionSettings() },
        onSwitchProfile: { [weak self] id in self?.switchProfile(id: id) ?? false }))
    bridge?.registerPluginInstance(
      EpgsNativePlayer(gateway: gateway, origin: origin, webView: webView))
    guard let webView = webView as? CookieGatedWebView else {
      return
    }
    let gate = NavigationGate(original: webView.navigationDelegate, port: Int(gateway.port))
    gate.onContentProcessTerminated = { [weak self] terminated in
      self?.recoverWebContent(terminated)
    }
    navigationGate = gate
    webView.navigationDelegate = gate
    guard let cookie = GatewayViewController.gatewayCookie(secret: gateway.secret) else {
      return
    }
    webView.configuration.websiteDataStore.httpCookieStore.setCookie(cookie) {
      DispatchQueue.main.async {
        webView.openGate()
        #if DEBUG
          // 開発用: `-EPGSDevInitialHash '#/onair/watch?...'` で起動直後に任意の画面を開く
          // (Simulator を自動操作して実測するため。Release ビルドには含まれない)
          if let hash = UserDefaults.standard.string(forKey: "EPGSDevInitialHash") {
            DispatchQueue.main.asyncAfter(deadline: .now() + 4) {
              let literal = hash.replacingOccurrences(of: "'", with: "\\'")
              webView.evaluateJavaScript("location.hash = '\(literal)'")
            }
          }
          // 開発用: `-EPGSDevEvalJS '<式>'` を起動 6 秒後に実行し、結果を console.log へ出す
          // (`simctl launch --console-pty` で読む。Simulator の WebView を自動で検証するため)
          if let script = UserDefaults.standard.string(forKey: "EPGSDevEvalJS") {
            DispatchQueue.main.asyncAfter(deadline: .now() + 6) {
              let wrapped =
                "Promise.resolve().then(async () => (\(script))).then("
                + "r => console.log('EPGSDEV ' + JSON.stringify(r)),"
                + " e => console.log('EPGSDEV ERR ' + e))"
              webView.evaluateJavaScript(wrapped)
            }
          }
        #endif
      }
    }
  }
}
