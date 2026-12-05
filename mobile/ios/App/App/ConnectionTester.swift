import Foundation

/// 接続確認の結果
enum ConnectionTestResult: Equatable {
  /// サーバーに届き、EPGStation の応答を受けた
  case reachable(version: String?)
  /// サーバーには届いたが、認証が要る (資格情報が無い・誤り)
  case needsAuth
  /// 届かなかった・EPGStation ではなかった。理由は利用者向けの文言
  case failed(String)
}

/// 接続先の URL へ `GET /api/version` を送り、届くかを確かめる。保存前の入力でも使える。
/// 認証情報は、その入力があるときだけ付ける。リダイレクトは追わない (ログイン画面への転送を成功と取り違えないため)
enum ConnectionTester {
  /// `<baseURL>/<subDirectory>/api/version` の URL を作る
  static func versionURL(baseURL: String, subDirectory: String) -> String {
    let sub = subDirectory.trimmingCharacters(in: CharacterSet(charactersIn: "/ \n\t"))
    var base = baseURL.trimmingCharacters(in: .whitespacesAndNewlines)
    while base.hasSuffix("/") {
      base.removeLast()
    }
    return base + (sub.isEmpty ? "" : "/\(sub)") + "/api/version"
  }

  /// 応答の本文から EPGStation のバージョンを取り出す。無ければ nil (EPGStation の応答ではない)
  static func parseVersion(_ data: Data) -> String? {
    guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let version = object["version"] as? String, !version.isEmpty
    else {
      return nil
    }
    return version
  }

  private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(
      _ session: URLSession, task: URLSessionTask,
      willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
      completionHandler: @escaping (URLRequest?) -> Void
    ) {
      completionHandler(nil)
    }
  }

  /// 接続を確かめる。完了は任意のスレッドで呼ばれる
  static func test(
    baseURL: String, subDirectory: String, cfID: String, cfSecret: String, username: String,
    password: String, completion: @escaping (ConnectionTestResult) -> Void
  ) {
    guard let url = URL(string: versionURL(baseURL: baseURL, subDirectory: subDirectory)),
      url.host != nil
    else {
      completion(.failed("URL の形式が正しくありません"))
      return
    }
    var request = URLRequest(url: url, timeoutInterval: 8)
    request.httpMethod = "GET"
    if !cfID.isEmpty && !cfSecret.isEmpty {
      request.setValue(cfID, forHTTPHeaderField: "CF-Access-Client-Id")
      request.setValue(cfSecret, forHTTPHeaderField: "CF-Access-Client-Secret")
    }
    if !username.isEmpty && !password.isEmpty,
      let token = "\(username):\(password)".data(using: .utf8)?.base64EncodedString()
    {
      request.setValue("Basic \(token)", forHTTPHeaderField: "Authorization")
    }
    let session = URLSession(
      configuration: .ephemeral, delegate: NoRedirect(), delegateQueue: nil)
    session.dataTask(with: request) { data, response, error in
      session.finishTasksAndInvalidate()
      if let error = error as? URLError {
        completion(.failed(reason(for: error)))
        return
      }
      guard let http = response as? HTTPURLResponse else {
        completion(.failed("接続できません。ネットワークと URL を確認してください"))
        return
      }
      switch http.statusCode {
      case 200..<300:
        if let version = parseVersion(data ?? Data()) {
          completion(.reachable(version: version))
        } else {
          completion(.failed("応答が EPGStation のものではありません (サブディレクトリを確認してください)"))
        }
      case 401, 403, 300..<400:
        completion(.needsAuth)
      case 404:
        completion(.failed("サーバーには届きましたが、EPGStation が見つかりません (サブディレクトリを確認してください)"))
      default:
        completion(.failed("サーバーがエラーを返しました (HTTP \(http.statusCode))"))
      }
    }.resume()
  }

  private static func reason(for error: URLError) -> String {
    switch error.code {
    case .cannotFindHost, .dnsLookupFailed:
      return "ホスト名を解決できません。URL を確認してください"
    case .timedOut:
      return "応答がありません (時間切れ)。ネットワークと URL を確認してください"
    case .secureConnectionFailed, .serverCertificateUntrusted, .serverCertificateHasBadDate,
      .serverCertificateHasUnknownRoot, .serverCertificateNotYetValid, .clientCertificateRejected:
      return "安全な接続を確立できません (証明書または https の設定を確認してください)"
    default:
      return "接続できません。ネットワークと URL を確認してください"
    }
  }
}
