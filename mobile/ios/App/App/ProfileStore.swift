import Foundation
import Security

/// 接続先一覧を Keychain へ保存する。旧版の単一プロファイルは初回読み込み時に一覧へ移行する
final class ProfileStore {
  private static let listAccount = "epgstation.mobile.profiles.v2"
  private static let legacyAccount = "epgstation.mobile.profile.v1"

  /// 保存済みの一覧を読む。旧版の保存があれば移行して新しい保存へ書き換え、旧版を消す
  /// - Returns: 接続先一覧 (未保存なら空)
  func loadList() throws -> ProfileList {
    if let data = try readItem(account: ProfileStore.listAccount) {
      return try JSONDecoder().decode(ProfileList.self, from: data)
    }
    guard let legacyData = try readItem(account: ProfileStore.legacyAccount) else {
      return ProfileList()
    }
    let legacy = try JSONDecoder().decode(LegacySavedProfile.self, from: legacyData)
    let list = ProfileList.migrating(from: legacy)
    if !list.profiles.isEmpty {
      try saveList(list)
    }
    try? deleteItem(account: ProfileStore.legacyAccount)
    return list
  }

  /// 一覧全体を保存する
  /// - Parameter list: 保存する一覧
  func saveList(_ list: ProfileList) throws {
    let data = try JSONEncoder().encode(list)
    try writeItem(account: ProfileStore.listAccount, data: data)
  }

  /// プロファイルを追加または置換する。選択中が無いときだけ選択も行う
  /// - Parameter profile: 保存するプロファイル
  /// - Returns: 保存後の一覧
  @discardableResult
  func upsert(_ profile: SavedProfile) throws -> ProfileList {
    var list = try loadList()
    list.upsert(profile)
    try saveList(list)
    return list
  }

  /// id のプロファイルだけを変更して保存する。対象が無ければ何もしない
  /// - Parameters:
  ///   - id: 対象のプロファイル id
  ///   - mutate: 変更内容
  func update(id: String, _ mutate: (inout SavedProfile) -> Void) throws {
    var list = try loadList()
    if list.update(id: id, mutate) {
      try saveList(list)
    }
  }

  /// 接続先を選び直して保存する
  /// - Parameter id: 選択するプロファイル id
  func select(id: String) throws {
    var list = try loadList()
    list.select(id: id)
    try saveList(list)
  }

  /// プロファイルを削除して保存する
  /// - Parameter id: 削除するプロファイル id
  func remove(id: String) throws {
    var list = try loadList()
    list.remove(id: id)
    try saveList(list)
  }

  private func readItem(account: String) throws -> Data? {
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
    return data
  }

  private func writeItem(account: String, data: Data) throws {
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

  private func deleteItem(account: String) throws {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrAccount as String: account,
    ]
    let status = SecItemDelete(query as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
    }
  }
}
