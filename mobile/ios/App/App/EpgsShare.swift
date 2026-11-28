import Capacitor
import Photos
import UIKit

/// Web UI から呼ぶ画像の保存・共有 (`client/src/platform/` の EpgsShare が対応する)。
/// Android 版 (`EpgsShare`) と同じ呼び出し方・戻り値にそろえてある。
///
/// - `saveImage`: 写真ライブラリへ追加する (PhotoKit, 追加のみの権限)。uri は `PHAsset.localIdentifier`
/// - `shareImage`: 一時ディレクトリへ書き出し、共有シートを開く
@objc(EpgsShare)
final class EpgsShare: CAPInstancePlugin, CAPBridgedPlugin {
  let identifier = "EpgsShare"
  let jsName = "EpgsShare"
  let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "saveImage", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "shareImage", returnType: CAPPluginReturnPromise),
  ]

  /// data URL からのデコードと、共有用の一時ファイルの書き出しを行うキュー
  private let workQueue = DispatchQueue(label: "EpgsShare.work", qos: .userInitiated)

  /// 画像を写真ライブラリへ保存する
  /// - Parameter call: `dataUrl` (画像の data URL) と `fileName` を受け取る。resolve は `{ uri }`
  @objc func saveImage(_ call: CAPPluginCall) {
    guard let dataUrl = call.getString("dataUrl") else {
      call.reject("dataUrl is required", EpgsShareError.invalidArgument.code)
      return
    }
    let requestedName = call.getString("fileName")
    workQueue.async {
      switch EpgsShareSupport.decodeImage(dataUrl: dataUrl) {
      case .failure(let error):
        call.reject(error.message, error.code)
      case .success(let image):
        let fileName = EpgsShareSupport.sanitizeFileName(
          requestedName, fileExtension: image.fileExtension)
        EpgsShare.requestAddOnlyAuthorization { authorized in
          guard authorized else {
            call.reject("写真ライブラリへの追加が許可されていません", EpgsShareError.permissionDenied.code)
            return
          }
          EpgsShare.addPhoto(data: image.data, fileName: fileName) { localIdentifier in
            if let localIdentifier = localIdentifier {
              call.resolve(["uri": localIdentifier])
            } else {
              call.reject("写真の保存に失敗しました", EpgsShareError.saveFailed.code)
            }
          }
        }
      }
    }
  }

  /// 画像を共有シートで渡す
  /// - Parameter call: `dataUrl`、`fileName`、任意の `text` を受け取る。resolve は `{ completed }`
  @objc func shareImage(_ call: CAPPluginCall) {
    guard let dataUrl = call.getString("dataUrl") else {
      call.reject("dataUrl is required", EpgsShareError.invalidArgument.code)
      return
    }
    let requestedName = call.getString("fileName")
    let text = call.getString("text")
    workQueue.async {
      switch EpgsShareSupport.decodeImage(dataUrl: dataUrl) {
      case .failure(let error):
        call.reject(error.message, error.code)
      case .success(let image):
        let fileName = EpgsShareSupport.sanitizeFileName(
          requestedName, fileExtension: image.fileExtension)
        guard let fileURL = EpgsShare.writeTemporaryFile(data: image.data, fileName: fileName)
        else {
          call.reject("一時ファイルを書き出せませんでした", EpgsShareError.shareFailed.code)
          return
        }
        DispatchQueue.main.async {
          self.presentShareSheet(call: call, fileURL: fileURL, text: text)
        }
      }
    }
  }

  /// 共有シートを表示する。completion で一時ファイルを消す
  private func presentShareSheet(call: CAPPluginCall, fileURL: URL, text: String?) {
    guard let presenter = EpgsShare.topViewController(from: bridge?.viewController) else {
      EpgsShare.removeTemporaryFile(fileURL)
      call.reject("共有画面を表示できませんでした", EpgsShareError.shareFailed.code)
      return
    }
    var items: [Any] = [fileURL]
    if let text = text, !text.isEmpty {
      items.append(text)
    }
    let activity = UIActivityViewController(activityItems: items, applicationActivities: nil)
    // iPad では popover として出すため、表示元を指定する。iPhone では無視される
    if let popover = activity.popoverPresentationController {
      popover.sourceView = presenter.view
      popover.sourceRect = CGRect(
        x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 1, height: 1)
      popover.permittedArrowDirections = []
    }
    activity.completionWithItemsHandler = { _, completed, _, _ in
      EpgsShare.removeTemporaryFile(fileURL)
      call.resolve(["completed": completed])
    }
    presenter.present(activity, animated: true)
  }

  // MARK: - PhotoKit

  /// 追加のみの権限を求める。許可 (制限付きを含む) のときだけ true を返す
  private static func requestAddOnlyAuthorization(_ completion: @escaping (Bool) -> Void) {
    PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
      let authorized = status == .authorized || status == .limited
      DispatchQueue.main.async { completion(authorized) }
    }
  }

  /// 画像データを写真ライブラリへ追加する。成功時は `PHAsset.localIdentifier` を返す
  private static func addPhoto(
    data: Data, fileName: String, completion: @escaping (String?) -> Void
  ) {
    var localIdentifier: String?
    PHPhotoLibrary.shared().performChanges(
      {
        let request = PHAssetCreationRequest.forAsset()
        let options = PHAssetResourceCreationOptions()
        options.originalFilename = fileName
        request.addResource(with: .photo, data: data, options: options)
        localIdentifier = request.placeholderForCreatedAsset?.localIdentifier
      },
      completionHandler: { success, _ in
        DispatchQueue.main.async {
          completion(success ? localIdentifier : nil)
        }
      })
  }

  // MARK: - 一時ファイル

  /// 共有用に一時ディレクトリへ書き出す。ファイルごとに専用のディレクトリを作る
  private static func writeTemporaryFile(data: Data, fileName: String) -> URL? {
    let directory = FileManager.default.temporaryDirectory
      .appendingPathComponent("epgs-share-\(UUID().uuidString)", isDirectory: true)
    do {
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      let fileURL = directory.appendingPathComponent(fileName)
      try data.write(to: fileURL, options: .atomic)
      return fileURL
    } catch {
      return nil
    }
  }

  /// 一時ファイルとその専用ディレクトリを消す
  private static func removeTemporaryFile(_ fileURL: URL) {
    try? FileManager.default.removeItem(at: fileURL.deletingLastPathComponent())
  }

  /// 最前面の表示中 ViewController を探す (モーダルが開いていればその上)
  private static func topViewController(from root: UIViewController?) -> UIViewController? {
    var current = root
    while let presented = current?.presentedViewController {
      current = presented
    }
    return current
  }
}

/// EpgsShare の失敗理由。`code` は Web UI へ reject の code として渡す
enum EpgsShareError: Error, Equatable {
  case invalidArgument
  case unsupportedType
  case tooLarge
  case permissionDenied
  case saveFailed
  case shareFailed

  var code: String {
    switch self {
    case .invalidArgument, .unsupportedType, .tooLarge:
      return "INVALID_ARGUMENT"
    case .permissionDenied:
      return "PERMISSION_DENIED"
    case .saveFailed:
      return "SAVE_FAILED"
    case .shareFailed:
      return "SHARE_FAILED"
    }
  }

  var message: String {
    switch self {
    case .invalidArgument:
      return "画像の data URL が不正です"
    case .unsupportedType:
      return "対応していない画像形式です"
    case .tooLarge:
      return "画像が大きすぎます (上限 20MB)"
    case .permissionDenied:
      return "写真ライブラリへの追加が許可されていません"
    case .saveFailed:
      return "写真の保存に失敗しました"
    case .shareFailed:
      return "共有できませんでした"
    }
  }
}

/// data URL の検証・ファイル名の無害化を行う純粋関数。副作用を持たない
enum EpgsShareSupport {
  /// 扱う画像の上限 (デコード後のバイト数)
  static let maxImageBytes = 20 * 1024 * 1024

  /// 許可する MIME type と、保存に使う拡張子
  static let allowedMimeTypes: [String: String] = [
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
    "image/gif": "gif",
  ]

  /// 検証済みの画像
  struct DecodedImage: Equatable {
    let data: Data
    let mimeType: String
    let fileExtension: String
  }

  /// data URL (`data:<mime>;base64,<payload>`) を検証してデコードする。
  /// Base64 のデコードは呼び出し側がメインスレッド外で行う前提
  static func decodeImage(dataUrl: String) -> Result<DecodedImage, EpgsShareError> {
    guard let parsed = parseDataUrl(dataUrl) else {
      return .failure(.invalidArgument)
    }
    guard let fileExtension = allowedMimeTypes[parsed.mimeType] else {
      return .failure(.unsupportedType)
    }
    // デコード前に文字数で上限を判定し、巨大な文字列を展開しない
    guard parsed.payload.utf8.count <= maxBase64Length else {
      return .failure(.tooLarge)
    }
    guard let data = Data(base64Encoded: parsed.payload) else {
      return .failure(.invalidArgument)
    }
    guard !data.isEmpty else {
      return .failure(.invalidArgument)
    }
    guard data.count <= maxImageBytes else {
      return .failure(.tooLarge)
    }
    return .success(
      DecodedImage(data: data, mimeType: parsed.mimeType, fileExtension: fileExtension))
  }

  /// Base64 文字列の上限長 (上限バイト数を 4 文字 / 3 バイトで換算した値)
  static var maxBase64Length: Int {
    (maxImageBytes + 2) / 3 * 4
  }

  /// `data:<mime>;base64,<payload>` を分解する。形式が合わなければ nil
  /// - Returns: MIME type は小文字化して返す
  static func parseDataUrl(_ value: String) -> (mimeType: String, payload: String)? {
    let prefix = "data:"
    let marker = ";base64,"
    guard value.hasPrefix(prefix), let markerRange = value.range(of: marker) else {
      return nil
    }
    let mimeStart = value.index(value.startIndex, offsetBy: prefix.count)
    guard mimeStart <= markerRange.lowerBound else {
      return nil
    }
    let mimeType = String(value[mimeStart..<markerRange.lowerBound]).lowercased()
    let payload = String(value[markerRange.upperBound...])
    guard !mimeType.isEmpty, !payload.isEmpty else {
      return nil
    }
    return (mimeType, payload)
  }

  /// ファイル名を安全な形にする。パス区切り・制御文字・Windows で使えない記号を除き、
  /// 長さを制限し、拡張子が無ければ付ける。空になったら `image` とする
  /// - Parameters:
  ///   - name: 呼び出し元が渡した名前 (nil 可)
  ///   - fileExtension: 画像形式から決まる拡張子 (ドットなし)
  static func sanitizeFileName(_ name: String?, fileExtension: String) -> String {
    let maxLength = 100
    let illegal = CharacterSet(charactersIn: "/\\:*?\"<>|")
    // パス成分だけを残す (ディレクトリ指定は捨てる)
    let base =
      (name ?? "")
      .components(separatedBy: CharacterSet(charactersIn: "/\\"))
      .last ?? ""
    var cleaned = ""
    for scalar in base.unicodeScalars {
      if CharacterSet.controlCharacters.contains(scalar) || illegal.contains(scalar) {
        cleaned.append("_")
      } else {
        cleaned.unicodeScalars.append(scalar)
      }
    }
    // 先頭のドットや空白は隠しファイル・空名の原因になるため落とす
    cleaned = cleaned.trimmingCharacters(in: CharacterSet(charactersIn: ". "))
    let extensionSuffix = "." + fileExtension.lowercased()
    if cleaned.isEmpty {
      cleaned = "image"
    }
    // 拡張子は画像形式に合わせる (大文字小文字を無視して既に付いていれば重ねない)
    let lowerCleaned = cleaned.lowercased()
    if !lowerCleaned.hasSuffix(extensionSuffix) {
      cleaned += extensionSuffix
    }
    if cleaned.count > maxLength {
      let stem = String(cleaned.dropLast(extensionSuffix.count))
      let allowed = max(1, maxLength - extensionSuffix.count)
      cleaned = String(stem.prefix(allowed)) + extensionSuffix
    }
    return cleaned
  }
}
