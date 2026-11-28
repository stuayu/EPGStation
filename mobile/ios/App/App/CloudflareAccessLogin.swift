import Foundation
import UIKit
import WebKit

/// 外部 URL のホストに一致する Cloudflare Access の Cookie を選ぶ純粋関数。
/// `CF_Authorization` が無ければ nil。あれば `CF_Authorization` と (あれば) `CF_Binding` を返す
/// - Parameters:
///   - cookies: WKWebView の Cookie 一覧
///   - host: 外部 URL のホスト名
/// - Returns: 取り込む Cookie 一覧。ログイン未完了なら nil
func cloudflareAccessCookies(_ cookies: [HTTPCookie], host: String) -> [HTTPCookie]? {
  let target = host.lowercased()
  guard !target.isEmpty else {
    return nil
  }
  let matching = cookies.filter { cookie in
    var domain = cookie.domain.lowercased()
    while domain.hasPrefix(".") {
      domain.removeFirst()
    }
    guard !domain.isEmpty else {
      return false
    }
    return target == domain || target.hasSuffix("." + domain)
  }
  guard let authorization = matching.first(where: { $0.name == "CF_Authorization" }) else {
    return nil
  }
  var result = [authorization]
  if let binding = matching.first(where: { $0.name == "CF_Binding" }) {
    result.append(binding)
  }
  return result
}

/// Cloudflare Access のブラウザログインを、素の WKWebView (永続化しないデータストア) で行う。
/// Capacitor の bridge を持たないため、ログイン画面が Web UI の JavaScript へ触れない
final class CloudflareLoginViewController: UIViewController, WKNavigationDelegate {
  /// ログインが完了し、対象ホストの Cookie が揃ったときに呼ぶ
  var onFinish: (([HTTPCookie]) -> Void)?
  /// 利用者がキャンセルしたときに呼ぶ
  var onCancel: (() -> Void)?

  private let url: URL
  private let host: String
  private var webView: WKWebView?
  private var finished = false

  /// - Parameter externalURL: 接続先の外部 URL (https)
  init?(externalURL: String) {
    guard let url = URL(string: externalURL), let host = url.host, !host.isEmpty else {
      return nil
    }
    self.url = url
    self.host = host
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    title = "Cloudflare Access"
    view.backgroundColor = .systemBackground
    navigationItem.leftBarButtonItem = UIBarButtonItem(
      barButtonSystemItem: .cancel, target: self, action: #selector(cancel))

    let notice = UILabel()
    notice.text =
      "Google でログインする場合、埋め込み画面は拒否されることがあります (回避策は実装していません)。"
    notice.font = .preferredFont(forTextStyle: .footnote)
    notice.textColor = .secondaryLabel
    notice.numberOfLines = 0
    notice.translatesAutoresizingMaskIntoConstraints = false

    // 永続化しない Cookie 保管庫を使い、ログインの状態を端末の他の WebView と共有しない
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = WKWebsiteDataStore.nonPersistent()
    let web = WKWebView(frame: .zero, configuration: configuration)
    web.navigationDelegate = self
    web.translatesAutoresizingMaskIntoConstraints = false
    webView = web

    view.addSubview(notice)
    view.addSubview(web)
    NSLayoutConstraint.activate([
      notice.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 8),
      notice.leadingAnchor.constraint(
        equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 16),
      notice.trailingAnchor.constraint(
        equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -16),
      web.topAnchor.constraint(equalTo: notice.bottomAnchor, constant: 8),
      web.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      web.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      web.bottomAnchor.constraint(equalTo: view.bottomAnchor),
    ])
    web.load(URLRequest(url: url))
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    checkCookies()
  }

  /// ナビゲーション完了ごとに Cookie を見て、対象ホストの CF_Authorization が揃っていれば完了にする
  private func checkCookies() {
    guard !finished, let store = webView?.configuration.websiteDataStore.httpCookieStore else {
      return
    }
    store.getAllCookies { [weak self] cookies in
      guard let self = self, !self.finished else {
        return
      }
      guard let matched = cloudflareAccessCookies(cookies, host: self.host) else {
        return
      }
      self.finished = true
      self.onFinish?(matched)
    }
  }

  @objc private func cancel() {
    onCancel?()
  }
}

/// ログイン画面を `presenter` から modal で開く。完了・キャンセル時に閉じるのは呼び出し側の責任ではなく、
/// この関数が `presenter` の `dismiss` で閉じてから結果を返す
enum CloudflareAccessLogin {
  /// - Parameters:
  ///   - presenter: 画面を重ねる元の画面
  ///   - externalURL: 接続先の外部 URL
  ///   - onFinish: Cookie が揃ったときに、閉じた後で呼ぶ
  static func present(
    from presenter: UIViewController, externalURL: String,
    onFinish: @escaping ([HTTPCookie]) -> Void
  ) {
    guard let login = CloudflareLoginViewController(externalURL: externalURL) else {
      return
    }
    login.onFinish = { [weak presenter] cookies in
      presenter?.dismiss(animated: true) {
        onFinish(cookies)
      }
    }
    login.onCancel = { [weak presenter] in
      presenter?.dismiss(animated: true)
    }
    let navigation = UINavigationController(rootViewController: login)
    presenter.present(navigation, animated: true)
  }
}
