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
    title = "サーバ"
    navigationItem.rightBarButtonItem = UIBarButtonItem(
      barButtonSystemItem: .add, target: self, action: #selector(addProfile))
    if canClose {
      navigationItem.leftBarButtonItem = UIBarButtonItem(
        barButtonSystemItem: .done, target: self, action: #selector(close))
    }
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
    // detailTextLabel を使うため subtitle 形式の cell を作る (default 形式には無い)
    let cell =
      tableView.dequeueReusableCell(withIdentifier: "profile")
      ?? UITableViewCell(style: .subtitle, reuseIdentifier: "profile")
    if list.profiles.isEmpty {
      cell.textLabel?.text = "接続先がありません。右上の + で追加してください。"
      cell.textLabel?.numberOfLines = 0
      cell.textLabel?.textColor = .secondaryLabel
      cell.accessoryType = .none
      cell.selectionStyle = .none
      return cell
    }
    let profile = list.profiles[indexPath.row]
    let isSelected = profile.id == list.selectedID
    cell.textLabel?.text = profile.displayName
    cell.textLabel?.textColor = .label
    cell.textLabel?.font =
      isSelected ? .preferredFont(forTextStyle: .headline) : .preferredFont(forTextStyle: .body)
    cell.detailTextLabel?.text = isSelected ? "使用中: \(profile.externalURL)" : profile.externalURL
    cell.detailTextLabel?.textColor = .secondaryLabel
    // 編集ボタンを常に出すため、選択状態は文字で示す
    cell.accessoryType = .detailButton
    cell.selectionStyle = .default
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
    _ tableView: UITableView, accessoryButtonTappedForRowWith indexPath: IndexPath
  ) {
    guard !list.profiles.isEmpty else {
      return
    }
    openEditor(list.profiles[indexPath.row], isNew: false)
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
    return UISwipeActionsConfiguration(actions: [delete])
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
