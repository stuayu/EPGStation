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

final class NavigationGate: NSObject, WKNavigationDelegate {
  weak var original: WKNavigationDelegate?
  let port: Int

  init(original: WKNavigationDelegate?, port: Int) {
    self.original = original
    self.port = port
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
  private(set) var backgroundAudio: EpgsBackgroundAudio?
  /// 接続先の一覧を開くときに呼ぶ (3 本指の長押しと EpgsApp.openConnectionSettings の両方から使う)
  var onSettings: (() -> Void)?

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

  override func instanceDescriptor() -> InstanceDescriptor {
    let descriptor = super.instanceDescriptor()
    descriptor.serverURL = origin
    return descriptor
  }

  override func webView(with frame: CGRect, configuration: WKWebViewConfiguration) -> WKWebView {
    CookieGatedWebView(frame: frame, configuration: configuration)
  }

  override func capacitorDidLoad() {
    let audio = EpgsBackgroundAudio(gateway: gateway, origin: origin)
    backgroundAudio = audio
    bridge?.registerPluginInstance(audio)
    bridge?.registerPluginInstance(
      EpgsAppPlugin(onOpenConnectionSettings: { [weak self] in self?.openConnectionSettings() }))
    bridge?.registerPluginInstance(
      EpgsNativePlayer(gateway: gateway, origin: origin, webView: webView))
    guard let webView = webView as? CookieGatedWebView else {
      return
    }
    let gate = NavigationGate(original: webView.navigationDelegate, port: Int(gateway.port))
    navigationGate = gate
    webView.navigationDelegate = gate
    guard
      let cookie = HTTPCookie(properties: [
        .domain: "127.0.0.1",
        .path: "/",
        .name: "epgs_gw",
        .value: gateway.secret,
        .init("HttpOnly"): "TRUE",
        .init("SameSite"): "Strict",
      ])
    else {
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
