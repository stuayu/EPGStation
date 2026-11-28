import Foundation

/// 接続先 1 件分の保存内容。Keychain にはこの配列 (`ProfileList`) を JSON で入れる。
struct SavedProfile: Codable, Equatable {
  /// プロファイルの一意 id (UUID 文字列)。ゲートウェイの識別子にも使う
  var id = UUID().uuidString
  /// 一覧に出す表示名 (任意)。空なら外部 URL を表示する
  var name = ""
  var externalURL = ""
  var subDirectory = ""
  var lanURL = ""
  var cfID = ""
  var cfSecret = ""
  var username = ""
  var password = ""
  /// ゲートウェイの待ち受けポート。プロファイルごとに別に持つ
  var port: UInt16 = 0
  /// 初回接続で得たサーバ指紋。保存済みなら以後の LAN 採用時に照合へ使う
  var fingerprint: String?
  /// Cloudflare Access のブラウザログインで得た Cookie (`CF_Authorization` など)
  var cookies: [StoredCookie] = []

  /// 一覧に出す名前。表示名が空なら外部 URL を使う
  var displayName: String {
    name.isEmpty ? externalURL : name
  }
}

/// 旧版 (単一プロファイル) の Keychain 保存形式。移行専用
struct LegacySavedProfile: Codable {
  var externalURL = ""
  var subDirectory = ""
  var lanURL = ""
  var cfID = ""
  var cfSecret = ""
  var username = ""
  var password = ""
  var port: UInt16 = 0
}

/// Cookie を Keychain へ保存できる形にしたもの。`HTTPCookie` 自体は Codable ではない
struct StoredCookie: Codable, Equatable {
  var name: String
  var value: String
  var domain: String
  var path: String
  var secure: Bool
  var expires: Date?

  /// 保存する Cookie から値を写す
  /// - Parameter cookie: WKWebView または Cookie 保管庫から得た Cookie
  init(_ cookie: HTTPCookie) {
    name = cookie.name
    value = cookie.value
    domain = cookie.domain
    path = cookie.path
    secure = cookie.isSecure
    expires = cookie.expiresDate
  }

  /// ゲートウェイへ渡す `HTTPCookie`。プロパティが不正なら nil
  var httpCookie: HTTPCookie? {
    var properties: [HTTPCookiePropertyKey: Any] = [
      .name: name,
      .value: value,
      .domain: domain,
      .path: path,
    ]
    if secure {
      properties[.secure] = "TRUE"
    }
    if let expires = expires {
      properties[.expires] = expires
    }
    return HTTPCookie(properties: properties)
  }
}

/// 保存済みの接続先一覧と選択中の id。純粋なデータ操作だけを持つ
struct ProfileList: Codable, Equatable {
  var selectedID: String?
  var profiles: [SavedProfile] = []

  /// 選択中のプロファイル。選択 id が一覧に無ければ nil
  var selected: SavedProfile? {
    guard let selectedID = selectedID else {
      return nil
    }
    return profiles.first { $0.id == selectedID }
  }

  /// 同じ id があれば置き換え、無ければ末尾へ追加する。選択中が無いときだけこの項目を選ぶ
  /// - Parameter profile: 保存するプロファイル
  mutating func upsert(_ profile: SavedProfile) {
    if let index = profiles.firstIndex(where: { $0.id == profile.id }) {
      profiles[index] = profile
    } else {
      profiles.append(profile)
    }
    if selected == nil {
      selectedID = profile.id
    }
  }

  /// id のプロファイルだけを変更する。見つかった場合は true を返す
  /// - Parameters:
  ///   - id: 対象のプロファイル id
  ///   - mutate: 変更内容
  /// - Returns: 対象が見つかって変更したか
  @discardableResult
  mutating func update(id: String, _ mutate: (inout SavedProfile) -> Void) -> Bool {
    guard let index = profiles.firstIndex(where: { $0.id == id }) else {
      return false
    }
    mutate(&profiles[index])
    return true
  }

  /// 選択を変える。存在しない id は無視する
  /// - Parameter id: 選択するプロファイル id
  mutating func select(id: String) {
    if profiles.contains(where: { $0.id == id }) {
      selectedID = id
    }
  }

  /// プロファイルを削除する。選択中を消した場合は先頭を選び直す
  /// - Parameter id: 削除するプロファイル id
  mutating func remove(id: String) {
    profiles.removeAll { $0.id == id }
    if selected == nil {
      selectedID = profiles.first?.id
    }
  }

  /// 旧版の単一プロファイルを一覧へ移す。外部 URL が空なら移行しない
  /// - Parameters:
  ///   - legacy: 旧版の保存内容 (無ければ nil)
  ///   - makeID: 新しい id を作る関数 (テスト差し替え用)
  /// - Returns: 移行後の一覧
  static func migrating(
    from legacy: LegacySavedProfile?, makeID: () -> String = { UUID().uuidString }
  ) -> ProfileList {
    guard let legacy = legacy, !legacy.externalURL.isEmpty else {
      return ProfileList()
    }
    var profile = SavedProfile()
    profile.id = makeID()
    profile.externalURL = legacy.externalURL
    profile.subDirectory = legacy.subDirectory
    profile.lanURL = legacy.lanURL
    profile.cfID = legacy.cfID
    profile.cfSecret = legacy.cfSecret
    profile.username = legacy.username
    profile.password = legacy.password
    profile.port = legacy.port
    var list = ProfileList()
    list.upsert(profile)
    return list
  }
}
