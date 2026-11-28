import AVFoundation
import Capacitor
import EPGSGateway
import UIKit
import WebKit

/// 映像を載せる UIView。レイヤーに AVPlayerLayer を使い、WebView の背面に置く。
final class PlayerHostView: UIView {
  override class var layerClass: AnyClass { AVPlayerLayer.self }

  /// 映像を描くレイヤー
  var playerLayer: AVPlayerLayer { layer as! AVPlayerLayer }

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .black
    playerLayer.videoGravity = .resizeAspect
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }
}

/// WebView から操作するネイティブ映像プレイヤーの Capacitor プラグイン。
/// Android 版 (`EpgsNativePlayerPlugin`) と同じメソッド名・イベント名・データ形式を持つ。
/// 映像は WebView の背面の AVPlayerLayer で描き、映像データは JS へ渡さない。
/// 状態は `state` / `clock` / `error` イベントで返す。
@objc(EpgsNativePlayer)
final class EpgsNativePlayer: CAPInstancePlugin, CAPBridgedPlugin {
  let identifier = "EpgsNativePlayer"
  let jsName = "EpgsNativePlayer"
  let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "load", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "setRect", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "play", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "pause", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "seek", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "setRate", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "selectAudioTrack", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getClock", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getStats", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "release", returnType: CAPPluginReturnPromise),
  ]

  private let gateway: Gateway
  private let origin: String
  /// 映像を重ねる対象の WebView。背面に映像を置き、WebView は透過にする
  private weak var targetWebView: WKWebView?
  private var hostView: PlayerHostView?
  private var session: NativePlayerSession?

  /// - Parameters:
  ///   - gateway: 認証 secret を持つローカルゲートウェイ
  ///   - origin: ゲートウェイの origin (`http://127.0.0.1:<port>`)
  ///   - webView: 映像を背面に置く WebView
  init(gateway: Gateway, origin: String, webView: WKWebView?) {
    self.gateway = gateway
    self.origin = origin
    self.targetWebView = webView
    super.init()
  }

  deinit {
    session?.release()
  }

  /// HLS の再生入口を読み込む。既存のプレイヤーは破棄する。
  /// HLS 以外のパスは `UNSUPPORTED_CONTAINER` で reject する。
  /// - Parameter call: `path` (ゲートウェイ相対), `positionSec?` (秒), `autoplay?` (既定 false)
  @objc func load(_ call: CAPPluginCall) {
    guard let path = call.getString("path") else {
      call.reject("Invalid path", "INVALID_PATH")
      return
    }
    guard let url = EpgsNativePlayerSupport.playbackURL(origin: origin, path: path) else {
      call.reject("Invalid path", "INVALID_PATH")
      return
    }
    guard EpgsNativePlayerSupport.isHLSPath(path) else {
      call.reject("Unsupported container", "UNSUPPORTED_CONTAINER")
      return
    }
    let position = call.getDouble("positionSec") ?? 0
    guard EpgsNativePlayerSupport.isValidPosition(position) else {
      call.reject("Invalid positionSec", "INVALID_POSITION")
      return
    }
    let autoplay = call.getBool("autoplay") ?? false
    // secret はログへ出さず、ゲートウェイの Cookie としてだけ渡す (既存の音声専用再生と同じ方式)
    guard
      let cookie = HTTPCookie(properties: [
        .domain: "127.0.0.1", .path: "/", .name: "epgs_gw", .value: gateway.secret,
      ])
    else {
      call.reject("Cookie is not available")
      return
    }
    DispatchQueue.main.async { [weak self] in
      guard let self = self else { return }
      let asset = AVURLAsset(url: url, options: [AVURLAssetHTTPCookiesKey: [cookie]])
      let host = self.attachHostView()
      self.session?.release()
      let next = NativePlayerSession(
        item: AVPlayerItem(asset: asset), positionSec: position, autoplay: autoplay)
      next.onEvent = { [weak self] name, data in
        self?.notifyListeners(name, data: data)
      }
      self.session = next
      host?.playerLayer.player = next.player
      call.resolve()
    }
  }

  /// 映像の矩形を CSS ピクセル (= point) で指定する。width=0 で非表示。
  /// 座標は WebView の左上を基準にする
  /// - Parameter call: `x`, `y`, `width`, `height`
  @objc func setRect(_ call: CAPPluginCall) {
    guard let x = call.getDouble("x"), let y = call.getDouble("y"),
      let width = call.getDouble("width"), let height = call.getDouble("height")
    else {
      call.reject("Invalid rect")
      return
    }
    DispatchQueue.main.async {
      guard let host = self.attachHostView(), let webView = self.targetWebView else {
        call.reject("WebView is not available")
        return
      }
      let origin = webView.frame.origin
      host.frame = EpgsNativePlayerSupport.frame(
        origin: origin, x: x, y: y, width: width, height: height)
      host.isHidden = width <= 0 || height <= 0
      call.resolve()
    }
  }

  /// 再生を始める
  @objc func play(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      self.session?.play()
      call.resolve()
    }
  }

  /// 一時停止する
  @objc func pause(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      self.session?.pause()
      call.resolve()
    }
  }

  /// 指定位置へシークする
  /// - Parameter call: `positionSec` (秒、0 以上の有限値)
  @objc func seek(_ call: CAPPluginCall) {
    guard let sec = call.getDouble("positionSec"), EpgsNativePlayerSupport.isValidPosition(sec)
    else {
      call.reject("Invalid positionSec")
      return
    }
    DispatchQueue.main.async {
      self.session?.seek(sec)
      call.resolve()
    }
  }

  /// 再生速度を変える
  /// - Parameter call: `rate` (0 より大きく 4 以下)
  @objc func setRate(_ call: CAPPluginCall) {
    guard let rate = call.getDouble("rate"), EpgsNativePlayerSupport.isValidRate(rate) else {
      call.reject("Invalid rate")
      return
    }
    DispatchQueue.main.async {
      self.session?.setRate(rate)
      call.resolve()
    }
  }

  /// 音声トラックを選ぶ
  /// - Parameter call: `index` (音声トラックの位置、0 始まり)
  @objc func selectAudioTrack(_ call: CAPPluginCall) {
    guard let index = call.getInt("index"), index >= 0 else {
      call.reject("Invalid index")
      return
    }
    DispatchQueue.main.async {
      guard let session = self.session, session.selectAudioTrack(index) else {
        call.reject("Audio track not found")
        return
      }
      call.resolve()
    }
  }

  /// 現在の再生時計 `{ positionSec, playing, buffering, durationSec }` を返す
  @objc func getClock(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      call.resolve(self.session?.clock() ?? EpgsNativePlayer.idleClock())
    }
  }

  /// 映像・バッファ・ビットレートの統計を返す。取れない値は null
  @objc func getStats(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      call.resolve(self.session?.stats() ?? EpgsNativePlayer.idleStats())
    }
  }

  /// プレイヤーを解放し、映像の描画先を WebView から外す
  @objc func release(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      self.releaseAll()
      call.resolve()
    }
  }

  /// 映像の描画先を WebView の背面へ置く (無ければ作る)。WebView は透過にする
  /// - Returns: 描画先。WebView が無いとき nil
  private func attachHostView() -> PlayerHostView? {
    guard let webView = targetWebView, let superview = webView.superview else { return nil }
    // WebView の背景を消し、背面の映像を透かす
    webView.isOpaque = false
    webView.backgroundColor = .clear
    webView.scrollView.backgroundColor = .clear
    let host = hostView ?? PlayerHostView(frame: .zero)
    hostView = host
    if host.superview !== superview {
      superview.insertSubview(host, belowSubview: webView)
    }
    return host
  }

  /// 映像とプレイヤーを解放し、描画先を superview から外す
  private func releaseAll() {
    session?.release()
    session = nil
    hostView?.playerLayer.player = nil
    hostView?.removeFromSuperview()
    hostView = nil
  }

  /// 再生前・解放後の時計 (JS の型を揃える)
  private static func idleClock() -> [String: Any] {
    [
      "positionSec": 0.0, "playing": false, "buffering": false, "durationSec": NSNull(),
    ]
  }

  /// 再生前・解放後の統計 (JS の型を揃える)
  private static func idleStats() -> [String: Any] {
    [
      "decoderName": NSNull(), "videoFormat": NSNull(), "droppedFrames": NSNull(),
      "totalFrames": NSNull(), "bufferedSec": 0.0, "indicatedBitrate": NSNull(),
    ]
  }
}
