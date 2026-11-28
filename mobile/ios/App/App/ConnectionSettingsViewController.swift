import EPGSGateway
import UIKit

/// 接続先 1 件の編集画面。保存は `ProfileStore` へ行い、結果は `onFinish` で一覧画面へ返す
final class ConnectionSettingsViewController: UIViewController {
  private let store: ProfileStore
  private let isNew: Bool
  private var draft: SavedProfile
  private let onFinish: (SavedProfile) -> Void
  private var fields: [UITextField] = []

  /// 入力欄の並び。`fields` のインデックスと対応する
  private enum Field: Int, CaseIterable {
    case name, externalURL, subDirectory, lanURL, cfID, cfSecret, username, password

    var label: String {
      switch self {
      case .name: return "表示名 (任意)"
      case .externalURL: return "外部 URL (https://...)"
      case .subDirectory: return "サブディレクトリ (任意)"
      case .lanURL: return "LAN URL (任意)"
      case .cfID: return "CF Access Client ID (任意)"
      case .cfSecret: return "CF Access Client Secret (任意)"
      case .username: return "Basic 認証ユーザー名 (任意)"
      case .password: return "Basic 認証パスワード (任意)"
      }
    }

    var isSecure: Bool {
      self == .cfSecret || self == .password
    }
  }

  /// - Parameters:
  ///   - store: 保存先
  ///   - profile: 編集するプロファイル (新規なら空)
  ///   - isNew: 一覧に無い新規追加か
  ///   - onFinish: 保存が終わったときに呼ぶ
  init(
    store: ProfileStore, profile: SavedProfile, isNew: Bool,
    onFinish: @escaping (SavedProfile) -> Void
  ) {
    self.store = store
    draft = profile
    self.isNew = isNew
    self.onFinish = onFinish
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    title = isNew ? "サーバを追加" : "サーバを編集"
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

    let values = [
      draft.name, draft.externalURL, draft.subDirectory, draft.lanURL, draft.cfID,
      draft.cfSecret, draft.username, draft.password,
    ]
    for field in Field.allCases {
      let textField = UITextField()
      textField.placeholder = field.label
      textField.accessibilityLabel = field.label
      textField.text = values[field.rawValue]
      textField.borderStyle = .roundedRect
      textField.autocapitalizationType = .none
      textField.autocorrectionType = .no
      textField.isSecureTextEntry = field.isSecure
      stack.addArrangedSubview(textField)
      fields.append(textField)
    }

    let loginButton = UIButton(type: .system)
    loginButton.setTitle("Cloudflare Access にログイン", for: .normal)
    loginButton.addTarget(self, action: #selector(loginToCloudflare), for: .touchUpInside)
    stack.addArrangedSubview(loginButton)

    let note = UILabel()
    note.text =
      "Cloudflare Access のログインで得た Cookie は、この接続先に保存されます。Google の認証は埋め込み画面では拒否されることがあります。"
    note.font = .preferredFont(forTextStyle: .footnote)
    note.textColor = .secondaryLabel
    note.numberOfLines = 0
    stack.addArrangedSubview(note)

    let button = UIButton(type: .system)
    button.setTitle(isNew ? "保存して接続" : "保存", for: .normal)
    button.addTarget(self, action: #selector(save), for: .touchUpInside)
    stack.addArrangedSubview(button)
  }

  /// 入力欄の内容を取り出す。文字列の前後の空白はここで落とす
  private func readFields() -> SavedProfile {
    let values = fields.map { $0.text ?? "" }
    var profile = draft
    profile.name = values[Field.name.rawValue].trimmingCharacters(in: .whitespacesAndNewlines)
    profile.externalURL = values[Field.externalURL.rawValue].trimmingCharacters(
      in: .whitespacesAndNewlines)
    profile.subDirectory = values[Field.subDirectory.rawValue].trimmingCharacters(
      in: .whitespacesAndNewlines)
    profile.lanURL = values[Field.lanURL.rawValue].trimmingCharacters(in: .whitespacesAndNewlines)
    profile.cfID = values[Field.cfID.rawValue]
    profile.cfSecret = values[Field.cfSecret.rawValue]
    profile.username = values[Field.username.rawValue]
    profile.password = values[Field.password.rawValue]
    return profile
  }

  @objc private func loginToCloudflare() {
    let current = readFields()
    guard let url = URL(string: current.externalURL), url.scheme?.lowercased() == "https",
      url.host != nil
    else {
      showError("Cloudflare Access のログインには https の外部 URL が必要です。")
      return
    }
    CloudflareAccessLogin.present(from: self, externalURL: current.externalURL) {
      [weak self] cookies in
      guard let self = self else {
        return
      }
      var profile = self.readFields()
      profile.cookies = cookies.map { StoredCookie($0) }
      // ログインの結果は保存して次回起動時に取り込む。以後の編集内容は保存ボタンで確定する
      do {
        try self.store.upsert(profile)
        self.draft = profile
      } catch {
        self.showError("Cookie を保存できませんでした。")
      }
    }
  }

  @objc private func save() {
    var profile = readFields()
    let credentials = !profile.cfID.isEmpty || !profile.username.isEmpty
    guard profile.cfID.isEmpty == profile.cfSecret.isEmpty,
      profile.username.isEmpty == profile.password.isEmpty,
      isAllowedServerURL(profile.externalURL, hasCredentials: credentials),
      profile.lanURL.isEmpty || isAllowedServerURL(profile.lanURL, hasCredentials: credentials)
    else {
      showError("URL と認証情報の組を確認してください。認証情報を使う公開接続先には HTTPS が必要です。")
      return
    }
    // URL を変えた接続先は別のサーバかもしれないため、保存済みの指紋を捨てる
    if profile.externalURL != draft.externalURL || profile.lanURL != draft.lanURL {
      profile.fingerprint = nil
    }
    do {
      try store.upsert(profile)
      onFinish(profile)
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
