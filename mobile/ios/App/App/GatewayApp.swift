import Capacitor
import EPGSGateway
import Security
import UIKit
import WebKit

struct SavedProfile: Codable {
  var externalURL = ""
  var subDirectory = ""
  var lanURL = ""
  var cfID = ""
  var cfSecret = ""
  var username = ""
  var password = ""
  var port: UInt16 = 0
}

final class ProfileStore {
  private let account = "epgstation.mobile.profile.v1"

  func load() throws -> SavedProfile? {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrAccount as String: account,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var result: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    if status == errSecItemNotFound {
      return nil
    }
    guard status == errSecSuccess, let data = result as? Data else {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
    }
    return try JSONDecoder().decode(SavedProfile.self, from: data)
  }

  func save(_ profile: SavedProfile) throws {
    let data = try JSONEncoder().encode(profile)
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrAccount as String: account,
    ]
    let attributes: [String: Any] = [
      kSecValueData as String: data,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
    if status == errSecItemNotFound {
      var item = query
      for (key, value) in attributes {
        item[key] = value
      }
      let addStatus = SecItemAdd(item as CFDictionary, nil)
      guard addStatus == errSecSuccess else {
        throw NSError(domain: NSOSStatusErrorDomain, code: Int(addStatus))
      }
    } else if status != errSecSuccess {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
    }
  }
}

final class SettingsViewController: UIViewController {
  private let store = ProfileStore()
  private let initial: SavedProfile
  private let onSave: (SavedProfile) -> Void
  private var fields: [UITextField] = []

  init(profile: SavedProfile, onSave: @escaping (SavedProfile) -> Void) {
    initial = profile
    self.onSave = onSave
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    let scroll = UIScrollView()
    let stack = UIStackView()
    stack.axis = .vertical
    stack.spacing = 16
    stack.isLayoutMarginsRelativeArrangement = true
    stack.directionalLayoutMargins = NSDirectionalEdgeInsets(
      top: 24, leading: 20, bottom: 24, trailing: 20)
    view.addSubview(scroll)
    scroll.addSubview(stack)
    scroll.translatesAutoresizingMaskIntoConstraints = false
    stack.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      scroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
      scroll.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
      scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      scroll.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
      stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
      stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
      stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
      stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
    ])
    let labels = [
      "外部 URL (https://...)", "サブディレクトリ (任意)", "LAN URL (任意)", "CF Access Client ID (任意)",
      "CF Access Client Secret (任意)", "Basic 認証ユーザー名 (任意)", "Basic 認証パスワード (任意)",
    ]
    let values = [
      initial.externalURL, initial.subDirectory, initial.lanURL, initial.cfID, initial.cfSecret,
      initial.username, initial.password,
    ]
    for index in labels.indices {
      let field = UITextField()
      field.placeholder = labels[index]
      field.accessibilityLabel = labels[index]
      field.text = values[index]
      field.borderStyle = .roundedRect
      field.autocapitalizationType = .none
      field.autocorrectionType = .no
      field.isSecureTextEntry = index == 4 || index == 6
      stack.addArrangedSubview(field)
      fields.append(field)
    }
    let button = UIButton(type: .system)
    button.setTitle("保存して接続", for: .normal)
    button.addTarget(self, action: #selector(save), for: .touchUpInside)
    stack.addArrangedSubview(button)
  }

  @objc private func save() {
    let values = fields.map { $0.text ?? "" }
    var profile = initial
    profile.externalURL = values[0].trimmingCharacters(in: .whitespacesAndNewlines)
    profile.subDirectory = values[1].trimmingCharacters(in: .whitespacesAndNewlines)
    profile.lanURL = values[2].trimmingCharacters(in: .whitespacesAndNewlines)
    profile.cfID = values[3]
    profile.cfSecret = values[4]
    profile.username = values[5]
    profile.password = values[6]
    let credentials = !profile.cfID.isEmpty || !profile.username.isEmpty
    guard profile.cfID.isEmpty == profile.cfSecret.isEmpty,
      profile.username.isEmpty == profile.password.isEmpty,
      isAllowedServerURL(profile.externalURL, hasCredentials: credentials),
      profile.lanURL.isEmpty || isAllowedServerURL(profile.lanURL, hasCredentials: credentials)
    else {
      showError("URL と認証情報の組を確認してください。認証情報を使う公開接続先には HTTPS が必要です。")
      return
    }
    do {
      try store.save(profile)
      onSave(profile)
    } catch {
      showError("設定を保存できませんでした。")
    }
  }

  private func showError(_ message: String) {
    let alert = UIAlertController(title: "設定エラー", message: message, preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: "OK", style: .default))
    present(alert, animated: true)
  }
}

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
    // 接続設定は 3 本指の長押しで開く (Web UI の画面を覆わないため。Web UI 側の入口は今後追加する)
    let gesture = UILongPressGestureRecognizer(target: self, action: #selector(openSettings))
    gesture.numberOfTouchesRequired = 3
    gesture.minimumPressDuration = 1.0
    view.addGestureRecognizer(gesture)
  }

  @objc private func openSettings(_ gesture: UILongPressGestureRecognizer) {
    guard gesture.state == .began else {
      return
    }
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
      }
    }
  }
}
