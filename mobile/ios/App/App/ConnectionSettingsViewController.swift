import EPGSGateway
import UIKit

/// ラベル・入力欄・説明 (またはエラー) をまとめた入力部品
final class LabeledField: UIStackView, UITextFieldDelegate {
  let textField = UITextField()
  private let captionLabel = UILabel()
  private let helperLabel = UILabel()
  private let helper: String?
  private(set) var hasError = false
  var onReturn: (() -> Void)?

  /// - Parameters:
  ///   - label: 入力欄の名前
  ///   - placeholder: 入力例
  ///   - helper: 入力の説明 (無ければ nil)
  ///   - required: 必須か (ラベルに * を付ける)
  ///   - secure: パスワードなど伏せ字の欄か (表示の切り替えを付ける)
  ///   - keyboard: キーボードの種類
  ///   - isLast: 最後の欄か (リターンキーを「完了」にする)
  init(
    label: String, placeholder: String, helper: String?, required: Bool = false,
    secure: Bool = false, keyboard: UIKeyboardType = .default, isLast: Bool = false
  ) {
    self.helper = helper
    super.init(frame: .zero)
    axis = .vertical
    spacing = 6

    captionLabel.text = required ? "\(label) *" : label
    captionLabel.font = .systemFont(
      ofSize: UIFont.preferredFont(forTextStyle: .footnote).pointSize, weight: .semibold)
    captionLabel.textColor = .secondaryLabel
    captionLabel.adjustsFontForContentSizeCategory = true

    textField.placeholder = placeholder
    textField.accessibilityLabel = label
    textField.font = .preferredFont(forTextStyle: .body)
    textField.adjustsFontForContentSizeCategory = true
    textField.autocapitalizationType = .none
    textField.autocorrectionType = .no
    textField.spellCheckingType = .no
    textField.keyboardType = keyboard
    textField.returnKeyType = isLast ? .done : .next
    textField.isSecureTextEntry = secure
    textField.clearButtonMode = secure ? .never : .whileEditing
    textField.delegate = self
    textField.backgroundColor = .tertiarySystemGroupedBackground
    textField.layer.cornerRadius = 10
    textField.layer.borderWidth = 1
    textField.layer.borderColor = UIColor.separator.cgColor
    textField.leftView = UIView(frame: CGRect(x: 0, y: 0, width: 12, height: 1))
    textField.leftViewMode = .always
    if secure {
      var config = UIButton.Configuration.plain()
      config.title = "表示"
      config.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: 8, bottom: 0, trailing: 12)
      let toggle = UIButton(configuration: config)
      toggle.accessibilityLabel = "入力内容の表示を切り替える"
      toggle.addAction(
        UIAction { [weak self, weak toggle] _ in
          guard let self = self, let toggle = toggle else {
            return
          }
          self.textField.isSecureTextEntry.toggle()
          var updated = toggle.configuration
          updated?.title = self.textField.isSecureTextEntry ? "表示" : "隠す"
          toggle.configuration = updated
        }, for: .touchUpInside)
      textField.rightView = toggle
      textField.rightViewMode = .always
    }
    textField.heightAnchor.constraint(greaterThanOrEqualToConstant: 48).isActive = true
    textField.addTarget(self, action: #selector(editingChanged), for: .editingChanged)

    helperLabel.font = .preferredFont(forTextStyle: .caption1)
    helperLabel.textColor = .secondaryLabel
    helperLabel.numberOfLines = 0
    helperLabel.adjustsFontForContentSizeCategory = true
    helperLabel.text = helper
    helperLabel.isHidden = helper == nil

    addArrangedSubview(captionLabel)
    addArrangedSubview(textField)
    addArrangedSubview(helperLabel)
  }

  @available(*, unavailable)
  required init(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  var value: String {
    textField.text ?? ""
  }

  /// エラーを欄の下に出す。nil で消して説明文へ戻す
  func setError(_ message: String?) {
    hasError = message != nil
    if let message = message {
      helperLabel.text = message
      helperLabel.textColor = .systemRed
      helperLabel.isHidden = false
      textField.layer.borderColor = UIColor.systemRed.cgColor
      textField.layer.borderWidth = 2
    } else {
      helperLabel.text = helper
      helperLabel.textColor = .secondaryLabel
      helperLabel.isHidden = helper == nil
      textField.layer.borderColor = UIColor.separator.cgColor
      textField.layer.borderWidth = 1
    }
  }

  @objc private func editingChanged() {
    if hasError {
      setError(nil)
    }
  }

  func textFieldDidBeginEditing(_ textField: UITextField) {
    if !hasError {
      textField.layer.borderColor = UIColor.tintColor.cgColor
      textField.layer.borderWidth = 2
    }
  }

  func textFieldDidEndEditing(_ textField: UITextField) {
    if !hasError {
      textField.layer.borderColor = UIColor.separator.cgColor
      textField.layer.borderWidth = 1
    }
  }

  func textFieldShouldReturn(_ textField: UITextField) -> Bool {
    if let onReturn = onReturn {
      onReturn()
    } else {
      textField.resignFirstResponder()
    }
    return true
  }
}

/// 接続先 1 件の編集画面。保存は `ProfileStore` へ行い、結果は `onFinish` で一覧画面へ返す
final class ConnectionSettingsViewController: UIViewController {
  private let store: ProfileStore
  private let isNew: Bool
  private var draft: SavedProfile
  private let onFinish: (SavedProfile) -> Void

  private let scroll = UIScrollView()
  private let stack = UIStackView()
  private let name = LabeledField(
    label: "表示名", placeholder: "例: 自宅の EPGStation", helper: "一覧に表示する名前です。空なら URL から付けます")
  private let externalURL = LabeledField(
    label: "外部 URL", placeholder: "https://epg.example.com",
    helper: "外出先から接続する URL です。https:// を省略すると https として扱います", required: true, keyboard: .URL)
  private let subDirectory = LabeledField(
    label: "サブディレクトリ", placeholder: "/epgstation",
    helper: "リバースプロキシで EPGStation を /epgstation のような場所に置いているときだけ入力します")
  private let lanURL = LabeledField(
    label: "LAN URL", placeholder: "http://192.168.1.10:8888",
    helper: "自宅の Wi-Fi にいるときは、こちらを優先して接続します。外では外部 URL に切り替わります", keyboard: .URL)
  private let cfID = LabeledField(
    label: "Client ID", placeholder: "CF-Access-Client-Id の値", helper: nil)
  private let cfSecret = LabeledField(
    label: "Client Secret", placeholder: "CF-Access-Client-Secret の値", helper: nil, secure: true)
  private let username = LabeledField(label: "ユーザー名", placeholder: "Basic 認証のユーザー名", helper: nil)
  private let password = LabeledField(
    label: "パスワード", placeholder: "Basic 認証のパスワード", helper: nil, secure: true, isLast: true)
  private let testResult = UILabel()
  private let authBody = UIStackView()
  private let authToggle = UIButton(type: .system)
  private let cfStatus = UILabel()
  private var testing = false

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
    title = isNew ? "接続先を追加" : "接続先を編集"
    view.backgroundColor = .systemGroupedBackground
    navigationItem.largeTitleDisplayMode = .never

    // 保存ボタンは下に固定する (キーボードを出しても隠れない)
    let bar = UIView()
    bar.backgroundColor = .secondarySystemGroupedBackground
    var saveConfig = UIButton.Configuration.filled()
    saveConfig.title = isNew ? "保存して接続" : "保存"
    saveConfig.cornerStyle = .large
    saveConfig.buttonSize = .large
    let saveButton = UIButton(configuration: saveConfig)
    saveButton.addTarget(self, action: #selector(save), for: .touchUpInside)
    let separator = UIView()
    separator.backgroundColor = .separator

    view.addSubview(scroll)
    view.addSubview(bar)
    bar.addSubview(saveButton)
    bar.addSubview(separator)
    scroll.addSubview(stack)
    for subview: UIView in [scroll, bar, saveButton, separator, stack] {
      subview.translatesAutoresizingMaskIntoConstraints = false
    }
    scroll.keyboardDismissMode = .interactive
    scroll.alwaysBounceVertical = true
    stack.axis = .vertical
    stack.spacing = 16
    stack.isLayoutMarginsRelativeArrangement = true
    stack.directionalLayoutMargins = NSDirectionalEdgeInsets(
      top: 16, leading: 16, bottom: 24, trailing: 16)
    NSLayoutConstraint.activate([
      scroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
      scroll.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
      scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      scroll.bottomAnchor.constraint(equalTo: bar.topAnchor),
      bar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      bar.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      bar.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
      separator.leadingAnchor.constraint(equalTo: bar.leadingAnchor),
      separator.trailingAnchor.constraint(equalTo: bar.trailingAnchor),
      separator.topAnchor.constraint(equalTo: bar.topAnchor),
      separator.heightAnchor.constraint(equalToConstant: 1 / UIScreen.main.scale),
      saveButton.leadingAnchor.constraint(equalTo: bar.leadingAnchor, constant: 16),
      saveButton.trailingAnchor.constraint(equalTo: bar.trailingAnchor, constant: -16),
      saveButton.topAnchor.constraint(equalTo: bar.topAnchor, constant: 12),
      saveButton.bottomAnchor.constraint(equalTo: bar.bottomAnchor, constant: -12),
      stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
      stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
      stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
      stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
    ])
    // 最下部は、キーボードがないときは安全領域の分だけ余白を取る
    bar.preservesSuperviewLayoutMargins = false

    buildCards()
    fill(from: draft)
    let hasAuth =
      !draft.cfID.isEmpty || !draft.username.isEmpty || !draft.cookies.isEmpty
    setAuthExpanded(hasAuth)
    refreshCfStatus()
    // 欄を順にたどれるようにする (リターンキーで次の欄へ)
    let order = [name, externalURL, subDirectory, lanURL, cfID, cfSecret, username, password]
    for (index, field) in order.enumerated() where index + 1 < order.count {
      let next = order[index + 1]
      field.onReturn = { next.textField.becomeFirstResponder() }
    }
  }

  // MARK: - 画面の組み立て

  private func card(title: String?, description: String?) -> (UIView, UIStackView) {
    let container = UIView()
    container.backgroundColor = .secondarySystemGroupedBackground
    container.layer.cornerRadius = 14
    let inner = UIStackView()
    inner.axis = .vertical
    inner.spacing = 14
    inner.translatesAutoresizingMaskIntoConstraints = false
    container.addSubview(inner)
    NSLayoutConstraint.activate([
      inner.leadingAnchor.constraint(equalTo: container.leadingAnchor, constant: 16),
      inner.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -16),
      inner.topAnchor.constraint(equalTo: container.topAnchor, constant: 16),
      inner.bottomAnchor.constraint(equalTo: container.bottomAnchor, constant: -16),
    ])
    if let title = title {
      let titleLabel = UILabel()
      titleLabel.text = title
      titleLabel.font = .preferredFont(forTextStyle: .headline)
      titleLabel.adjustsFontForContentSizeCategory = true
      let head = UIStackView(arrangedSubviews: [titleLabel])
      head.axis = .vertical
      head.spacing = 4
      if let description = description {
        let desc = UILabel()
        desc.text = description
        desc.font = .preferredFont(forTextStyle: .footnote)
        desc.textColor = .secondaryLabel
        desc.numberOfLines = 0
        desc.adjustsFontForContentSizeCategory = true
        head.addArrangedSubview(desc)
      }
      inner.addArrangedSubview(head)
    }
    return (container, inner)
  }

  private func buildCards() {
    // 接続先
    let (connectCard, connectInner) = card(title: "接続先", description: "サーバーの場所を入力します")
    connectInner.addArrangedSubview(name)
    connectInner.addArrangedSubview(externalURL)
    connectInner.addArrangedSubview(subDirectory)
    var testConfig = UIButton.Configuration.bordered()
    testConfig.title = "接続を確認"
    testConfig.cornerStyle = .large
    testConfig.buttonSize = .large
    let testButton = UIButton(configuration: testConfig)
    testButton.addTarget(self, action: #selector(testConnection), for: .touchUpInside)
    connectInner.addArrangedSubview(testButton)
    testResult.font = .preferredFont(forTextStyle: .footnote)
    testResult.numberOfLines = 0
    testResult.adjustsFontForContentSizeCategory = true
    testResult.isHidden = true
    connectInner.addArrangedSubview(testResult)
    stack.addArrangedSubview(connectCard)

    // 自宅の LAN
    let (lanCard, lanInner) = card(
      title: "自宅の LAN (任意)", description: "自宅では LAN 経由のほうが速く、通信量も使いません")
    lanInner.addArrangedSubview(lanURL)
    stack.addArrangedSubview(lanCard)

    // 認証 (必要なときだけ開く)
    let (authCard, authInner) = card(title: nil, description: nil)
    authToggle.contentHorizontalAlignment = .leading
    authToggle.titleLabel?.font = .preferredFont(forTextStyle: .headline)
    authToggle.addTarget(self, action: #selector(toggleAuth), for: .touchUpInside)
    authInner.addArrangedSubview(authToggle)
    authBody.axis = .vertical
    authBody.spacing = 14
    let cfTitle = UILabel()
    cfTitle.text = "Cloudflare Access"
    cfTitle.font = .preferredFont(forTextStyle: .subheadline)
    let cfNote = UILabel()
    cfNote.text = "Service Token (ID と Secret) を入力するか、下のボタンでログインして Cookie を取り込みます"
    cfNote.font = .preferredFont(forTextStyle: .caption1)
    cfNote.textColor = .secondaryLabel
    cfNote.numberOfLines = 0
    authBody.addArrangedSubview(cfTitle)
    authBody.addArrangedSubview(cfNote)
    authBody.addArrangedSubview(cfID)
    authBody.addArrangedSubview(cfSecret)
    cfStatus.font = .preferredFont(forTextStyle: .footnote)
    cfStatus.textColor = .secondaryLabel
    cfStatus.numberOfLines = 0
    authBody.addArrangedSubview(cfStatus)
    var loginConfig = UIButton.Configuration.bordered()
    loginConfig.title = "Cloudflare Access にログイン"
    loginConfig.cornerStyle = .large
    loginConfig.buttonSize = .large
    let loginButton = UIButton(configuration: loginConfig)
    loginButton.addTarget(self, action: #selector(loginToCloudflare), for: .touchUpInside)
    authBody.addArrangedSubview(loginButton)
    let warn = UILabel()
    warn.text =
      "Google を ID プロバイダーにしている場合、アプリ内の画面では Google がログインを拒否することがあります。その場合は Service Token を使ってください"
    warn.font = .preferredFont(forTextStyle: .caption1)
    warn.textColor = .secondaryLabel
    warn.numberOfLines = 0
    authBody.addArrangedSubview(warn)
    let basicTitle = UILabel()
    basicTitle.text = "Basic 認証"
    basicTitle.font = .preferredFont(forTextStyle: .subheadline)
    authBody.setCustomSpacing(24, after: warn)
    authBody.addArrangedSubview(basicTitle)
    authBody.addArrangedSubview(username)
    authBody.addArrangedSubview(password)
    authInner.addArrangedSubview(authBody)
    stack.addArrangedSubview(authCard)
  }

  private func setAuthExpanded(_ expanded: Bool) {
    authBody.isHidden = !expanded
    authToggle.setTitle((expanded ? "▾ " : "▸ ") + "認証 (任意)", for: .normal)
  }

  @objc private func toggleAuth() {
    setAuthExpanded(authBody.isHidden)
  }

  private func fill(from profile: SavedProfile) {
    name.textField.text = profile.name
    externalURL.textField.text = profile.externalURL
    subDirectory.textField.text = profile.subDirectory
    lanURL.textField.text = profile.lanURL
    cfID.textField.text = profile.cfID
    cfSecret.textField.text = profile.cfSecret
    username.textField.text = profile.username
    password.textField.text = profile.password
  }

  private func refreshCfStatus() {
    if isNew && draft.cookies.isEmpty {
      cfStatus.text = "Cloudflare Access: 保存後にログインできます"
    } else if !draft.cookies.isEmpty {
      cfStatus.text = "Cloudflare Access: ログイン済み (Cookie を端末に保存しています)"
    } else {
      cfStatus.text = "Cloudflare Access: 未ログイン"
    }
  }

  // MARK: - 入力の検証と保存

  /// URL の入力を整える。前後の空白と末尾の / を除き、スキームが無ければ接続先に応じて補う
  private func normalizeURL(_ raw: String) -> String {
    var value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    while value.hasSuffix("/") {
      value.removeLast()
    }
    if value.isEmpty {
      return value
    }
    return value.contains("://") ? value : "\(defaultScheme(for: value))://\(value)"
  }

  /// 入力欄の内容を取り出す。URL は整え、他の文字列の前後の空白は落とす
  private func readFields() -> SavedProfile {
    var profile = draft
    profile.name = name.value.trimmingCharacters(in: .whitespacesAndNewlines)
    profile.externalURL = normalizeURL(externalURL.value)
    profile.subDirectory = subDirectory.value.trimmingCharacters(in: .whitespacesAndNewlines)
    profile.lanURL = normalizeURL(lanURL.value)
    profile.cfID = cfID.value
    profile.cfSecret = cfSecret.value
    profile.username = username.value
    profile.password = password.value
    return profile
  }

  /// 入力を検証する。不正な欄にはその場にエラーを出し、最初の欄へ移る。問題が無ければ入力内容を返す
  private func validatedProfile() -> SavedProfile? {
    for field in [externalURL, lanURL, cfID, cfSecret, username, password] {
      field.setError(nil)
    }
    let profile = readFields()
    let credentials = !profile.cfID.isEmpty || !profile.username.isEmpty
    var firstError: LabeledField?
    func fail(_ field: LabeledField, _ message: String) {
      field.setError(message)
      if firstError == nil {
        firstError = field
      }
    }
    if profile.externalURL.isEmpty {
      fail(externalURL, "外部 URL を入力してください")
    } else if !isAllowedServerURL(profile.externalURL, hasCredentials: credentials) {
      fail(
        externalURL,
        credentials
          ? "認証情報を使う公開 URL には https が必要です (例: https://epg.example.com)"
          : "URL の形式が正しくありません (例: https://epg.example.com)")
    }
    if !profile.lanURL.isEmpty && !isAllowedServerURL(profile.lanURL, hasCredentials: credentials) {
      fail(lanURL, "LAN URL の形式が正しくありません (例: http://192.168.1.10:8888)")
    }
    if profile.cfID.isEmpty != profile.cfSecret.isEmpty {
      fail(profile.cfID.isEmpty ? cfID : cfSecret, "Client ID と Client Secret は両方入力してください")
    }
    if profile.username.isEmpty != profile.password.isEmpty {
      fail(profile.username.isEmpty ? username : password, "ユーザー名とパスワードは両方入力してください")
    }
    if let field = firstError {
      if field === cfID || field === cfSecret || field === username || field === password {
        setAuthExpanded(true)
      }
      field.textField.becomeFirstResponder()
      scroll.scrollRectToVisible(
        field.convert(field.bounds, to: scroll).insetBy(dx: 0, dy: -24), animated: true)
      return nil
    }
    externalURL.textField.text = profile.externalURL
    if !profile.lanURL.isEmpty {
      lanURL.textField.text = profile.lanURL
    }
    return profile
  }

  @objc private func testConnection() {
    guard !testing, let profile = validatedProfile() else {
      return
    }
    testing = true
    testResult.textColor = .secondaryLabel
    testResult.text = "確認しています…"
    testResult.isHidden = false
    var targets = [("外部 URL", profile.externalURL)]
    if !profile.lanURL.isEmpty {
      targets.append(("LAN URL", profile.lanURL))
    }
    let group = DispatchGroup()
    var results = [(String, ConnectionTestResult)?](repeating: nil, count: targets.count)
    let lock = NSLock()
    for (index, target) in targets.enumerated() {
      group.enter()
      ConnectionTester.test(
        baseURL: target.1, subDirectory: profile.subDirectory, cfID: profile.cfID,
        cfSecret: profile.cfSecret, username: profile.username, password: profile.password
      ) { result in
        lock.lock()
        results[index] = (target.0, result)
        lock.unlock()
        group.leave()
      }
    }
    group.notify(queue: .main) { [weak self] in
      guard let self = self else {
        return
      }
      self.testing = false
      self.showTestResults(results.compactMap { $0 })
    }
  }

  private func showTestResults(_ results: [(String, ConnectionTestResult)]) {
    let text = NSMutableAttributedString()
    let font = UIFont.preferredFont(forTextStyle: .footnote)
    for (index, item) in results.enumerated() {
      if index > 0 {
        text.append(NSAttributedString(string: "\n"))
      }
      let (mark, message, color): (String, String, UIColor)
      switch item.1 {
      case .reachable(let version):
        (mark, message, color) = (
          "✓", "接続できました" + (version.map { " (EPGStation \($0))" } ?? ""), .systemGreen
        )
      case .needsAuth:
        (mark, message, color) = ("!", "サーバーに届きました。認証が必要です (認証の欄を確認してください)", .secondaryLabel)
      case .failed(let reason):
        (mark, message, color) = ("✗", reason, .systemRed)
      }
      text.append(
        NSAttributedString(
          string: "\(mark) \(item.0): \(message)",
          attributes: [.foregroundColor: color, .font: font]))
    }
    testResult.attributedText = text
    testResult.isHidden = false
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
        self.refreshCfStatus()
      } catch {
        self.showError("Cookie を保存できませんでした。")
      }
    }
  }

  @objc private func save() {
    guard var profile = validatedProfile() else {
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
