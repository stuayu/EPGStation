import UIKit

/// 保存済みの接続先一覧。選択・追加・編集・削除を行う。
/// 行をタップすると選択して接続し、詳細ボタンで編集画面を開く
final class ProfileListViewController: UITableViewController {
  private let store: ProfileStore
  private let canClose: Bool
  private var list = ProfileList()
  private let onConnect: (SavedProfile) -> Void
  private let onClose: () -> Void
  private var pendingMessage: String?

  /// - Parameters:
  ///   - store: 保存先
  ///   - canClose: 閉じる操作を出すか (接続中の画面から開いたときだけ true)
  ///   - message: 開いたときに出す案内 (接続失敗など)
  ///   - onConnect: 接続先が選ばれたときに呼ぶ
  ///   - onClose: 閉じる操作のときに呼ぶ
  init(
    store: ProfileStore, canClose: Bool, message: String?,
    onConnect: @escaping (SavedProfile) -> Void, onClose: @escaping () -> Void
  ) {
    self.store = store
    self.canClose = canClose
    pendingMessage = message
    self.onConnect = onConnect
    self.onClose = onClose
    super.init(style: .insetGrouped)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    title = "接続先"
    tableView.backgroundColor = .systemGroupedBackground
    tableView.separatorStyle = .none
    tableView.register(ProfileCell.self, forCellReuseIdentifier: ProfileCell.identifier)
    tableView.rowHeight = UITableView.automaticDimension
    tableView.estimatedRowHeight = 110
    if canClose {
      navigationItem.leftBarButtonItem = UIBarButtonItem(
        barButtonSystemItem: .done, target: self, action: #selector(close))
    }
    // 追加は、右上の小さい + ではなく、一覧の下に大きなボタンで常に出す
    var config = UIButton.Configuration.filled()
    config.title = "接続先を追加"
    config.image = UIImage(systemName: "plus")
    config.imagePadding = 8
    config.cornerStyle = .large
    config.buttonSize = .large
    let add = UIButton(configuration: config)
    add.addTarget(self, action: #selector(addProfile), for: .touchUpInside)
    let footer = UIView(frame: CGRect(x: 0, y: 0, width: 0, height: 84))
    add.translatesAutoresizingMaskIntoConstraints = false
    footer.addSubview(add)
    NSLayoutConstraint.activate([
      add.leadingAnchor.constraint(equalTo: footer.leadingAnchor, constant: 16),
      add.trailingAnchor.constraint(equalTo: footer.trailingAnchor, constant: -16),
      add.topAnchor.constraint(equalTo: footer.topAnchor, constant: 16),
      add.heightAnchor.constraint(greaterThanOrEqualToConstant: 52),
    ])
    tableView.tableFooterView = footer
  }

  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    reload()
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    // 案内は一度だけ表示する (編集画面から戻ったときに再表示しない)
    guard let message = pendingMessage else {
      return
    }
    pendingMessage = nil
    let alert = UIAlertController(title: "接続エラー", message: message, preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: "OK", style: .default))
    present(alert, animated: true)
  }

  /// 保存内容を読み直して表を更新する
  private func reload() {
    do {
      list = try store.loadList()
    } catch {
      list = ProfileList()
      showAlert("保存された接続先を読み込めませんでした。")
    }
    tableView.reloadData()
  }

  override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
    list.profiles.isEmpty ? 1 : list.profiles.count
  }

  override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath)
    -> UITableViewCell
  {
    let cell =
      tableView.dequeueReusableCell(withIdentifier: ProfileCell.identifier, for: indexPath)
      as! ProfileCell
    if list.profiles.isEmpty {
      cell.configureEmpty()
      return cell
    }
    let profile = list.profiles[indexPath.row]
    cell.configure(profile: profile, selected: profile.id == list.selectedID)
    return cell
  }

  override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
    tableView.deselectRow(at: indexPath, animated: true)
    guard !list.profiles.isEmpty else {
      return
    }
    let profile = list.profiles[indexPath.row]
    do {
      try store.select(id: profile.id)
    } catch {
      showAlert("接続先を保存できませんでした。")
      return
    }
    onConnect(profile)
  }

  override func tableView(
    _ tableView: UITableView, trailingSwipeActionsConfigurationForRowAt indexPath: IndexPath
  ) -> UISwipeActionsConfiguration? {
    guard !list.profiles.isEmpty else {
      return nil
    }
    let profile = list.profiles[indexPath.row]
    let delete = UIContextualAction(style: .destructive, title: "削除") {
      [weak self] _, _, done in
      guard let self = self else {
        done(false)
        return
      }
      do {
        try self.store.remove(id: profile.id)
        self.reload()
        done(true)
      } catch {
        self.showAlert("接続先を削除できませんでした。")
        done(false)
      }
    }
    let edit = UIContextualAction(style: .normal, title: "編集") { [weak self] _, _, done in
      self?.openEditor(profile, isNew: false)
      done(true)
    }
    edit.backgroundColor = .systemBlue
    return UISwipeActionsConfiguration(actions: [delete, edit])
  }

  @objc private func addProfile() {
    openEditor(SavedProfile(), isNew: true)
  }

  @objc private func close() {
    onClose()
  }

  /// 編集画面を開く。保存されたら一覧へ戻る。新規または選択中の接続先は接続し直す
  private func openEditor(_ profile: SavedProfile, isNew: Bool) {
    let editor = ConnectionSettingsViewController(
      store: store, profile: profile, isNew: isNew
    ) { [weak self] saved in
      guard let self = self else {
        return
      }
      if isNew || saved.id == self.list.selectedID {
        do {
          try self.store.select(id: saved.id)
        } catch {
          self.showAlert("接続先を保存できませんでした。")
          return
        }
        self.onConnect(saved)
      } else {
        self.navigationController?.popViewController(animated: true)
        self.reload()
      }
    }
    navigationController?.pushViewController(editor, animated: true)
  }

  private func showAlert(_ text: String) {
    let alert = UIAlertController(title: "エラー", message: text, preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: "OK", style: .default))
    present(alert, animated: true)
  }
}

/// 接続先 1 件のカード。名前・URL・LAN・認証の種類 (値は出さない) を示し、使用中の接続先には印を付ける。
/// 行を押すとその接続先で開く。編集・削除は左へのスワイプ
final class ProfileCell: UITableViewCell {
  static let identifier = "profileCard"
  private let card = UIView()
  private let nameLabel = UILabel()
  private let badge = UILabel()
  private let urlLabel = UILabel()
  private let detailLabel = UILabel()
  private let hintLabel = UILabel()

  override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
    super.init(style: style, reuseIdentifier: reuseIdentifier)
    backgroundColor = .clear
    selectionStyle = .none
    card.backgroundColor = .secondarySystemGroupedBackground
    card.layer.cornerRadius = 14
    card.translatesAutoresizingMaskIntoConstraints = false
    contentView.addSubview(card)

    nameLabel.font = .preferredFont(forTextStyle: .headline)
    nameLabel.adjustsFontForContentSizeCategory = true
    nameLabel.numberOfLines = 0
    badge.text = "使用中"
    badge.font = .systemFont(ofSize: 12, weight: .semibold)
    badge.textColor = .systemGreen
    badge.layer.borderColor = UIColor.systemGreen.cgColor
    badge.layer.borderWidth = 1
    badge.layer.cornerRadius = 8
    badge.textAlignment = .center
    badge.setContentHuggingPriority(.required, for: .horizontal)
    urlLabel.font = .preferredFont(forTextStyle: .subheadline)
    urlLabel.textColor = .secondaryLabel
    urlLabel.numberOfLines = 0
    detailLabel.font = .preferredFont(forTextStyle: .caption1)
    detailLabel.textColor = .secondaryLabel
    detailLabel.numberOfLines = 0
    hintLabel.font = .preferredFont(forTextStyle: .caption1)
    hintLabel.textColor = .tertiaryLabel
    hintLabel.text = "押すとこの接続先で開きます。左へスワイプで編集・削除"

    let head = UIStackView(arrangedSubviews: [nameLabel, badge])
    head.alignment = .center
    head.spacing = 8
    let stack = UIStackView(arrangedSubviews: [head, urlLabel, detailLabel, hintLabel])
    stack.axis = .vertical
    stack.spacing = 4
    stack.translatesAutoresizingMaskIntoConstraints = false
    card.addSubview(stack)
    NSLayoutConstraint.activate([
      card.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 16),
      card.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -16),
      card.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 6),
      card.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -6),
      stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 16),
      stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -16),
      stack.topAnchor.constraint(equalTo: card.topAnchor, constant: 14),
      stack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -14),
    ])
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func setHighlighted(_ highlighted: Bool, animated: Bool) {
    super.setHighlighted(highlighted, animated: animated)
    card.alpha = highlighted ? 0.6 : 1
  }

  func configureEmpty() {
    nameLabel.text = "接続先がありません"
    badge.isHidden = true
    urlLabel.text = "下の「接続先を追加」から、EPGStation のサーバーを登録してください"
    detailLabel.isHidden = true
    hintLabel.isHidden = true
    isUserInteractionEnabled = false
  }

  func configure(profile: SavedProfile, selected: Bool) {
    isUserInteractionEnabled = true
    nameLabel.text = profile.displayName
    badge.isHidden = !selected
    let sub = profile.subDirectory.trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
    urlLabel.text = profile.externalURL + (sub.isEmpty ? "" : "/\(sub)")
    var details: [String] = []
    if !profile.lanURL.isEmpty {
      details.append("LAN: \(profile.lanURL)")
    }
    var auth: [String] = []
    if !profile.cfID.isEmpty { auth.append("Cloudflare Access (Service Token)") }
    if !profile.cookies.isEmpty { auth.append("Cloudflare Access (ログイン済み)") }
    if !profile.username.isEmpty { auth.append("Basic 認証") }
    if !auth.isEmpty {
      details.append("認証: " + auth.joined(separator: "、"))
    }
    detailLabel.text = details.joined(separator: "\n")
    detailLabel.isHidden = details.isEmpty
    hintLabel.isHidden = false
  }
}
