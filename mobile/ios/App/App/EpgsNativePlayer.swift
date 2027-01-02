import AVFoundation
import AVKit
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
    CAPPluginMethod(name: "setVolume", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "selectAudioTrack", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getControls", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "enterPip", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "setFullscreen", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "syncLive", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getClock", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getStats", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "release", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "setPipEnabled", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "captureFrame", returnType: CAPPluginReturnPromise),
  ]

  /// PiP 中かどうか。`EpgsBackgroundAudio` が PiP 中の背景音声への切替を避けるために読む (main スレッドで扱う)
  private(set) static var isPictureInPictureActive = false
  /// PiP が終わったことを知らせる通知 (EpgsBackgroundAudio が背景に留まっている場合の切替に使う)
  static let pipDidStopNotification = Notification.Name("EpgsNativePlayerPipDidStop")
  /// 背景音声 (音声専用再生) が始まった通知。見えない映像の配信を保持し続けないよう、keep を止める
  static let audioOnlyDidStartNotification = Notification.Name("EpgsNativePlayerAudioOnlyDidStart")
  /// 生存中のプレイヤー。`EpgsBackgroundAudio` が背景移行時の判定に使う
  private static weak var current: EpgsNativePlayer?

  private let gateway: Gateway
  private let origin: String
  /// 映像を重ねる対象の WebView。背面に映像を置き、WebView は透過にする
  private weak var targetWebView: WKWebView?
  private var hostView: PlayerHostView?
  private var session: NativePlayerSession?
  /// ホームへ戻ったときに PiP へ自動で入るか (既定 true、`setPipEnabled` で変える)
  private var pipEnabled = true
  private var pip: AVPictureInPictureController?
  /// HLS 配信の停止タイマーを、JS が止まっていても更新し続ける (PiP・背景で映像と音声が切れないように)
  private var keeper: NativeStreamKeeper?

  /// - Parameters:
  ///   - gateway: 認証 secret を持つローカルゲートウェイ
  ///   - origin: ゲートウェイの origin (`http://127.0.0.1:<port>`)
  ///   - webView: 映像を背面に置く WebView
  init(gateway: Gateway, origin: String, webView: WKWebView?) {
    self.gateway = gateway
    self.origin = origin
    self.targetWebView = webView
    super.init()
    EpgsNativePlayer.current = self
    NotificationCenter.default.addObserver(
      self, selector: #selector(audioOnlyDidStart(_:)),
      name: EpgsNativePlayer.audioOnlyDidStartNotification, object: nil)
  }

  /// 音声専用再生へ切り替わった。映像の配信は見えないので、保持をやめてサーバー側の停止に任せる
  @objc private func audioOnlyDidStart(_ notification: Notification) {
    DispatchQueue.main.async {
      self.keeper?.stop()
      self.keeper = nil
    }
  }

  deinit {
    NotificationCenter.default.removeObserver(self)
    keeper?.stop()
    session?.release()
  }

  /// バックグラウンド移行時に音声専用再生へ切り替えるべきでないか。
  /// PiP 中、または PiP へ自動で入る条件 (再生中・有効・PiP 可能) が揃っているときは true
  static var suppressesBackgroundAudio: Bool {
    current?.shouldSuppressBackgroundAudio ?? false
  }

  /// 映像プレイヤーを利用者が停止しているか (背景音声を始めない判定)
  static var isPlaybackPaused: Bool {
    current?.session?.isPausedByRequest ?? false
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
      AppLog.shared.add(
        .info, "player", "load path=\(path) position=\(position) autoplay=\(autoplay)")
      let asset = AVURLAsset(url: url, options: [AVURLAssetHTTPCookiesKey: [cookie]])
      let host = self.attachHostView()
      self.session?.release()
      let next = NativePlayerSession(
        item: AVPlayerItem(asset: asset), positionSec: position, autoplay: autoplay)
      next.onEvent = { [weak self] name, data in
        self?.notifyListeners(name, data: data)
      }
      self.session = next
      self.keeper?.stop()
      self.keeper = nil
      if let streamId = EpgsNativePlayerSupport.hlsStreamId(path: path),
        let keeper = NativeStreamKeeper(origin: self.origin, streamId: streamId, cookie: cookie)
      {
        keeper.start()
        self.keeper = keeper
      }
      host?.playerLayer.player = next.player
      if let host = host {
        self.ensurePictureInPicture(for: host)
      }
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
      guard let host = self.attachHostView(), self.targetWebView != nil else {
        call.reject("WebView is not available")
        return
      }
      if self.lastRect.map({ $0.x != x || $0.y != y || $0.width != width || $0.height != height })
        ?? true
      {
        AppLog.shared.add(
          .debug, "player", "setRect x=\(Int(x)) y=\(Int(y)) w=\(Int(width)) h=\(Int(height))")
      }
      self.lastRect = (x, y, width, height)
      self.applyRect(to: host)
      call.resolve()
    }
  }

  /// 最後に JS から受け取った映像の矩形。描画先 (`hostView`) を作り直したときに、送り直しを待たずに適用する
  private var lastRect: (x: Double, y: Double, width: Double, height: Double)?

  /// 保持している矩形を描画先へ適用する
  private func applyRect(to host: PlayerHostView) {
    guard let rect = lastRect, let webView = targetWebView else { return }
    // JS の座標 (getBoundingClientRect) は、WebView の「コンテンツ領域」の左上が基準になる。
    // capacitor.config.ts の contentInset: 'always' で safe area の内側へ収めているため、
    // コンテンツ領域の左上は WebView の frame 原点より adjustedContentInset だけ内側にある。
    // これを足さないと、映像だけがノッチ・ステータスバーの分 (約 60pt) 上へずれる
    let inset = webView.scrollView.adjustedContentInset
    let origin = CGPoint(
      x: webView.frame.origin.x + inset.left, y: webView.frame.origin.y + inset.top)
    host.frame = EpgsNativePlayerSupport.frame(
      origin: origin, x: rect.x, y: rect.y, width: rect.width, height: rect.height)
    host.isHidden = rect.width <= 0 || rect.height <= 0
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

  /// プレイヤーの音量を変更する。端末全体の音量は変えない。
  @objc func setVolume(_ call: CAPPluginCall) {
    guard let volume = call.getDouble("volume"), (0...1).contains(volume) else {
      call.reject("Invalid volume")
      return
    }
    DispatchQueue.main.async {
      self.session?.setVolume(Float(volume))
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

  /// 現在のメディアと端末が提供する操作を返す。
  @objc func getControls(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      call.resolve([
        "audioTracks": self.session?.audioTrackCount ?? 0,
        "pip": self.pip != nil,
      ])
    }
  }

  /// ライブのシーク可能な最新位置へ移る。
  @objc func syncLive(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      self.session?.syncLive()
      call.resolve()
    }
  }

  /// 操作バーから PiP へ移る。
  @objc func enterPip(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      guard let pip = self.pip, pip.isPictureInPicturePossible else {
        call.reject("PiP is not available")
        return
      }
      pip.startPictureInPicture()
      call.resolve()
    }
  }

  /// 全画面の出入り。入るときは横向きへ回し、ステータスバーを隠す。
  @objc func setFullscreen(_ call: CAPPluginCall) {
    guard let enabled = call.getBool("enabled") else {
      call.reject("enabled is required")
      return
    }
    // Web プレイヤーの全画面は要素の全画面表示に任せ、その外側 (セーフエリア) の色だけを黒にする
    let backgroundOnly = call.getBool("backgroundOnly") ?? false
    DispatchQueue.main.async {
      if backgroundOnly {
        (self.bridge?.viewController as? GatewayViewController)?.setLetterboxBlack(enabled)
      } else {
        self.applyFullscreen(enabled)
      }
      call.resolve()
    }
  }

  /// 全画面の状態を端末へ反映する (main スレッド)。
  private func applyFullscreen(_ enabled: Bool) {
    (bridge?.viewController as? GatewayViewController)?.setPlayerFullscreen(enabled)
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

  /// プレイヤーを解放し、映像の描画先を WebView から外す。
  /// `keepPresentation` が true (読み直し) のときは、全画面と PiP を保つ
  @objc func release(_ call: CAPPluginCall) {
    let keepPresentation = call.getBool("keepPresentation") ?? false
    DispatchQueue.main.async {
      if keepPresentation {
        self.releaseForReload()
      } else {
        self.releaseAll()
      }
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
    let created = hostView == nil
    let host = hostView ?? PlayerHostView(frame: .zero)
    hostView = host
    if host.superview !== superview {
      superview.insertSubview(host, belowSubview: webView)
    }
    // 解放後に作り直した描画先は、前回の矩形を引き継ぐ (frame が空のままだと映像が出ない)
    if created { applyRect(to: host) }
    return host
  }

  /// PiP の有効・無効を変える。無効にしたときは PiP 中なら閉じる
  /// - Parameter call: `enabled` (既定 true)
  @objc func setPipEnabled(_ call: CAPPluginCall) {
    let enabled = call.getBool("enabled") ?? true
    DispatchQueue.main.async {
      self.pipEnabled = enabled
      self.pip?.canStartPictureInPictureAutomaticallyFromInline = enabled
      if !enabled, self.pip?.isPictureInPictureActive == true {
        self.pip?.stopPictureInPicture()
      }
      call.resolve()
    }
  }

  /// 現在位置の映像フレームを画像 (data URL) にして返す。再生は止めない。
  /// 元の映像解像度のまま返し、`maxWidth` を指定したときだけ縮小する。
  /// - Parameter call: `format?` ("jpeg" | "png", 既定 jpeg), `quality?` (0 から 1, 既定 0.9), `maxWidth?` (1 以上)
  @objc func captureFrame(_ call: CAPPluginCall) {
    let parsed = EpgsNativePlayerSupport.captureRequest(
      format: call.options["format"], quality: call.options["quality"],
      maxWidth: call.options["maxWidth"])
    let request: EpgsNativePlayerSupport.CaptureRequest
    switch parsed {
    case .failure(let error):
      call.reject(error.message, error.code)
      return
    case .success(let value):
      request = value
    }
    DispatchQueue.main.async {
      guard let session = self.session else {
        call.reject("Player is not loaded", "NOT_LOADED")
        return
      }
      session.captureFrame(request) { result in
        switch result {
        case .success(let frame):
          call.resolve(frame.jsObject)
        case .failure(let error):
          call.reject(error.message, error.code)
        }
      }
    }
  }

  /// バックグラウンド移行時に音声専用再生へ切り替えるべきでないかの判定本体
  private var shouldSuppressBackgroundAudio: Bool {
    if EpgsNativePlayer.isPictureInPictureActive { return true }
    // PiP は背景移行の直後に自動で始まり、その通知が届く前に背景音声の判定が走るため、開始条件も見る
    guard pipEnabled, let pip = pip, pip.isPictureInPicturePossible else { return false }
    return session?.isPlaying ?? false
  }

  /// 映像レイヤーに PiP コントローラを用意する (既にあれば何もしない)。
  /// 非対応端末では何もしない (再生自体は続ける)
  /// - Parameter host: 映像を載せる View
  private func ensurePictureInPicture(for host: PlayerHostView) {
    guard pip == nil, AVPictureInPictureController.isPictureInPictureSupported() else { return }
    AppLog.shared.add(.debug, "pip", "controller created enabled=\(pipEnabled)")
    // PiP は再生カテゴリが無いと始まらないため、映像を読み込むときに設定する
    try? AVAudioSession.sharedInstance().setCategory(.playback)
    try? AVAudioSession.sharedInstance().setActive(true)
    guard let controller = AVPictureInPictureController(playerLayer: host.playerLayer) else {
      return
    }
    controller.delegate = self
    controller.canStartPictureInPictureAutomaticallyFromInline = pipEnabled
    pip = controller
  }

  /// PiP の開始・終了を記録し、変化があったときだけ `pip` イベントを送る
  /// - Parameter active: PiP 中か
  private func setPictureInPictureActive(_ active: Bool) {
    guard EpgsNativePlayer.isPictureInPictureActive != active else { return }
    EpgsNativePlayer.isPictureInPictureActive = active
    notifyListeners("pip", data: ["active": active])
  }

  /// 読み直し用の解放。描画先・PiP・全画面は次の `load` まで保つ
  private func releaseForReload() {
    AppLog.shared.add(.info, "player", "release for reload")
    keeper?.stop()
    keeper = nil
    if EpgsNativePlayer.isPictureInPictureActive {
      // item を外すと PiP が閉じるため、次の load で差し替えるまで止めておく
      session?.detach()
    } else {
      session?.release()
      session = nil
      hostView?.playerLayer.player = nil
    }
  }

  /// 映像とプレイヤーを解放し、描画先を superview から外す
  private func releaseAll() {
    AppLog.shared.add(.info, "player", "release")
    // 全画面のまま離れても、向きの固定とバーの非表示を残さない
    applyFullscreen(false)
    if pip?.isPictureInPictureActive == true {
      pip?.stopPictureInPicture()
    }
    pip?.delegate = nil
    pip = nil
    setPictureInPictureActive(false)
    keeper?.stop()
    keeper = nil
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

extension EpgsNativePlayer: AVPictureInPictureControllerDelegate {
  /// PiP が始まった
  func pictureInPictureControllerDidStartPictureInPicture(
    _ pictureInPictureController: AVPictureInPictureController
  ) {
    AppLog.shared.add(.info, "pip", "didStart")
    setPictureInPictureActive(true)
  }

  func pictureInPictureControllerWillStartPictureInPicture(
    _ pictureInPictureController: AVPictureInPictureController
  ) {
    AppLog.shared.add(.info, "pip", "willStart")
  }

  func pictureInPictureController(
    _ pictureInPictureController: AVPictureInPictureController,
    failedToStartPictureInPictureWithError error: Error
  ) {
    AppLog.shared.add(
      .error, "pip", "failedToStart \((error as NSError).domain)/\((error as NSError).code)")
  }

  func pictureInPictureControllerWillStopPictureInPicture(
    _ pictureInPictureController: AVPictureInPictureController
  ) {
    AppLog.shared.add(.info, "pip", "willStop")
  }

  /// PiP の「アプリへ戻る」操作。映像は背面の AVPlayerLayer のままアプリ側へ戻るので、すぐに完了を返す。
  /// 実装しないと、戻る操作の後にシステムの復帰処理が完了せず、映像が出ない状態になることがある
  func pictureInPictureController(
    _ pictureInPictureController: AVPictureInPictureController,
    restoreUserInterfaceForPictureInPictureStopWithCompletionHandler completionHandler:
      @escaping (Bool) -> Void
  ) {
    AppLog.shared.add(.info, "pip", "restoreUserInterface")
    completionHandler(true)
  }

  /// PiP が終わった (閉じた、または全画面へ戻した)
  func pictureInPictureControllerDidStopPictureInPicture(
    _ pictureInPictureController: AVPictureInPictureController
  ) {
    AppLog.shared.add(.info, "pip", "didStop")
    setPictureInPictureActive(false)
    // 背景に留まったまま閉じられた場合に、EpgsBackgroundAudio が音声専用再生へ切り替えられるよう知らせる
    NotificationCenter.default.post(name: EpgsNativePlayer.pipDidStopNotification, object: nil)
  }
}
