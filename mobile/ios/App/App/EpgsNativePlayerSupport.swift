import AVFoundation
import Foundation
import UIKit

/// ネイティブ映像プレイヤー (`EpgsNativePlayer`) の純粋な判定・変換関数。
/// 副作用を持たないため、AVPlayer や WebView が無くても検証できる。
enum EpgsNativePlayerSupport {
  /// ネイティブ再生で受け付ける最大の再生速度
  static let maxRate = 4.0

  /// ゲートウェイ相対パスを 127.0.0.1 上の再生 URL へ変換する。
  /// 絶対 URL や `//` 始まりのパスは外部への接続になるため受け付けない (Android 版と同じ規則)。
  ///
  /// - Parameters:
  ///   - origin: ゲートウェイの origin (`http://127.0.0.1:<port>`)
  ///   - path: `/api/...` 形式のパス
  /// - Returns: 再生 URL。不正なパスのとき nil
  static func playbackURL(origin: String, path: String) -> URL? {
    guard path.hasPrefix("/"), !path.hasPrefix("//"), !path.contains("://") else {
      return nil
    }
    return URL(string: origin + path)
  }

  /// パスが HLS のプレイリスト (`.m3u8`) かを判定する。
  /// EPGStation の HLS は `/api/streams/{live|recorded}/{id}/hls` で配信を開始して streamId を受け取り、
  /// プレイリストは `/streamfiles/stream<streamId>.m3u8` (または in-memory HLS の同等パス) で読む。
  /// 開始 API 自体は JSON を返すので AVPlayer には渡せない。
  /// AVPlayer は MPEG-TS を progressive 再生できないため、プレイリスト以外は受け付けない。クエリは判定に使わない。
  ///
  /// - Parameter path: ゲートウェイ相対パス
  /// - Returns: `.m3u8` で終わる絶対パスなら true
  static func isHLSPath(_ path: String) -> Bool {
    let pathOnly =
      path.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
      .first.map(String.init) ?? ""
    return pathOnly.hasPrefix("/") && !pathOnly.hasPrefix("//")
      && pathOnly.lowercased().hasSuffix(".m3u8")
  }

  /// HLS のプレイリストのパス (`/streamfiles/stream<streamId>.m3u8`、クエリは無視) から streamId を取り出す。
  /// 変種プレイリスト (`stream<N>v.m3u8` など) や別のパスは nil。
  ///
  /// - Parameter path: ゲートウェイ相対パス
  /// - Returns: streamId。該当しなければ nil
  static func hlsStreamId(path: String) -> Int? {
    let pathOnly =
      path.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
      .first.map(String.init) ?? ""
    let prefix = "/streamfiles/stream"
    let suffix = ".m3u8"
    guard pathOnly.hasPrefix(prefix), pathOnly.hasSuffix(suffix) else { return nil }
    let digits = pathOnly.dropFirst(prefix.count).dropLast(suffix.count)
    guard !digits.isEmpty, digits.allSatisfy({ $0.isASCII && $0.isNumber }) else { return nil }
    return Int(digits)
  }

  /// CSS ピクセルの矩形を、WebView の superview 上の矩形へ変換する。
  /// 負の値・NaN・無限大は 0 へ丸める。WebView の原点を足すため、WebView が画面の端からずれていても位置が合う。
  ///
  /// - Parameters:
  ///   - origin: WebView の superview 上の原点
  ///   - x: WebView 基準の左端 (CSS ピクセル = point)
  ///   - y: WebView 基準の上端
  ///   - width: 幅 (0 で非表示)
  ///   - height: 高さ
  /// - Returns: superview 上の矩形
  static func frame(origin: CGPoint, x: Double, y: Double, width: Double, height: Double)
    -> CGRect
  {
    CGRect(
      x: origin.x + CGFloat(finiteNonNegative(x)),
      y: origin.y + CGFloat(finiteNonNegative(y)),
      width: CGFloat(finiteNonNegative(width)),
      height: CGFloat(finiteNonNegative(height)))
  }

  /// 再生速度が受け付け範囲 (0 より大きく `maxRate` 以下) か
  ///
  /// - Parameter rate: 再生速度
  /// - Returns: 有効なら true
  static func isValidRate(_ rate: Double) -> Bool {
    rate.isFinite && rate > 0 && rate <= maxRate
  }

  /// シーク位置として使える値か (有限かつ 0 以上)
  ///
  /// - Parameter sec: 秒
  /// - Returns: 有効なら true
  static func isValidPosition(_ sec: Double) -> Bool {
    sec.isFinite && sec >= 0
  }

  /// `CMTime` を有限の秒へ変換する。不定・無限大は nil
  ///
  /// - Parameter time: 変換する時刻
  /// - Returns: 秒。取れないとき nil
  static func seconds(_ time: CMTime) -> Double? {
    let value = CMTimeGetSeconds(time)
    return value.isFinite ? value : nil
  }

  /// 現在位置を含む読み込み済み範囲の終端までの秒数を返す。範囲が無いときは 0
  ///
  /// - Parameters:
  ///   - ranges: `AVPlayerItem.loadedTimeRanges` の値
  ///   - position: 現在位置 (秒)
  /// - Returns: 現在位置から先に読み込み済みの秒数
  static func bufferedSec(ranges: [CMTimeRange], position: Double) -> Double {
    var ahead = 0.0
    for value in ranges {
      guard let start = seconds(value.start), let duration = seconds(value.duration) else {
        continue
      }
      let end = start + duration
      if start <= position && position <= end {
        ahead = max(ahead, end - position)
      }
    }
    return ahead
  }

  /// AVPlayer のエラーを `NETWORK | NO_DECODER | PARSE_FAILED | PLAYBACK_FAILED` へ写す。
  ///
  /// - Parameter error: 発生したエラー (nil のときは `PLAYBACK_FAILED`)
  /// - Returns: JS 向けのエラーコード
  static func errorCode(_ error: Error?) -> String {
    guard let error = error else { return "PLAYBACK_FAILED" }
    let nsError = error as NSError
    if nsError.domain == NSURLErrorDomain { return "NETWORK" }
    if let avError = error as? AVError {
      switch avError.code {
      case .decoderNotFound, .decoderTemporarilyUnavailable:
        return "NO_DECODER"
      case .fileFormatNotRecognized, .failedToParse:
        return "PARSE_FAILED"
      default:
        return "PLAYBACK_FAILED"
      }
    }
    return "PLAYBACK_FAILED"
  }

  /// フレームキャプチャの画像形式 (`captureFrame` の `format`)
  enum CaptureImageFormat: String {
    case jpeg
    case png

    /// data URL の先頭部分 (MIME 型と base64 の宣言)
    var dataURLPrefix: String {
      switch self {
      case .jpeg:
        return "data:image/jpeg;base64,"
      case .png:
        return "data:image/png;base64,"
      }
    }
  }

  /// 検証済みの `captureFrame` 引数
  struct CaptureRequest {
    let format: CaptureImageFormat
    /// JPEG の画質 (0 から 1)。PNG では使わない
    let quality: Double
    /// 縮小後の最大幅 (px)。nil のときは映像の解像度のまま
    let maxWidth: Int?
  }

  /// `captureFrame` の引数エラー。`code` と `message` をそのまま reject へ渡す
  struct CaptureArgumentError: Error {
    let code: String
    let message: String
  }

  /// 縮小後の寸法。`scaled` は実際に縮小したかどうか
  struct ScaledSize: Equatable {
    let width: Int
    let height: Int
    let scaled: Bool
  }

  /// 既定の JPEG 画質
  static let defaultCaptureQuality = 0.9

  /// 直前に取り出したフレームを再利用してよい時刻の差 (秒)。再生を止めた後に同じ位置を取り直すときに使う
  static let frameReuseToleranceSec = 0.1

  /// `captureFrame` の引数を検証する。未指定 (undefined / null) は既定値にし、
  /// 指定されているのに型や範囲が合わないものは既定値へ落とさず拒否する。
  ///
  /// - Parameters:
  ///   - format: `"jpeg"` / `"png"`。未指定は jpeg
  ///   - quality: 0 から 1 の数値。未指定は `defaultCaptureQuality`
  ///   - maxWidth: 1 以上の数値 (小数は切り捨て)。未指定は縮小しない
  /// - Returns: 検証済みの引数、または拒否理由
  static func captureRequest(format: Any?, quality: Any?, maxWidth: Any?)
    -> Result<CaptureRequest, CaptureArgumentError>
  {
    let parsedFormat: CaptureImageFormat
    if isAbsent(format) {
      parsedFormat = .jpeg
    } else if let text = format as? String, let value = CaptureImageFormat(rawValue: text) {
      parsedFormat = value
    } else {
      return .failure(
        CaptureArgumentError(code: "INVALID_FORMAT", message: "format must be jpeg or png"))
    }

    var parsedQuality = defaultCaptureQuality
    if !isAbsent(quality) {
      guard let value = number(quality), value.isFinite, value >= 0, value <= 1 else {
        return .failure(
          CaptureArgumentError(code: "INVALID_QUALITY", message: "quality must be between 0 and 1"))
      }
      parsedQuality = value
    }

    var parsedMaxWidth: Int?
    if !isAbsent(maxWidth) {
      guard let value = number(maxWidth), value.isFinite, value >= 1, value <= Double(Int32.max)
      else {
        return .failure(
          CaptureArgumentError(code: "INVALID_MAX_WIDTH", message: "maxWidth must be 1 or more"))
      }
      parsedMaxWidth = Int(value.rounded(.down))
    }

    return .success(
      CaptureRequest(format: parsedFormat, quality: parsedQuality, maxWidth: parsedMaxWidth))
  }

  /// 元の映像寸法から、`maxWidth` へ縮めたときの寸法を求める。
  /// 元の幅以下 (または未指定) のときは縮小しない。縦横比は保ち、高さは 1 以上に丸める。
  ///
  /// - Parameters:
  ///   - sourceWidth: 元の幅 (px)
  ///   - sourceHeight: 元の高さ (px)
  ///   - maxWidth: 縮小後の最大幅。nil は縮小しない
  /// - Returns: 出力寸法と縮小したかどうか
  static func scaledSize(sourceWidth: Int, sourceHeight: Int, maxWidth: Int?) -> ScaledSize {
    guard sourceWidth > 0, sourceHeight > 0, let maxWidth = maxWidth, maxWidth > 0,
      maxWidth < sourceWidth
    else {
      return ScaledSize(width: sourceWidth, height: sourceHeight, scaled: false)
    }
    let ratio = Double(maxWidth) / Double(sourceWidth)
    let height = max(1, Int((Double(sourceHeight) * ratio).rounded()))
    return ScaledSize(width: maxWidth, height: height, scaled: true)
  }

  /// JS から渡された値が「未指定」(undefined / null) か
  private static func isAbsent(_ raw: Any?) -> Bool {
    raw == nil || raw is NSNull
  }

  /// JS から渡された数値を Double にする。数値でなければ nil
  private static func number(_ raw: Any?) -> Double? {
    if let value = raw as? Double { return value }
    if let value = raw as? Int { return Double(value) }
    return nil
  }

  /// 有限で 0 以上の値へ丸める (NaN・無限大・負の値は 0)
  private static func finiteNonNegative(_ value: Double) -> Double {
    guard value.isFinite, value > 0 else { return 0 }
    return value
  }
}
