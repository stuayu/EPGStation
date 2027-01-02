import AVFoundation
import CoreImage
import CoreVideo
import EPGSGateway
import Foundation
import UIKit
import os

/// `captureFrame` の結果 (JS へは `jsObject` で渡す)
struct NativeCapturedFrame {
  /// `data:image/jpeg;base64,...` などの data URL
  let dataUrl: String
  /// 出力画像の幅 (px)
  let width: Int
  /// 出力画像の高さ (px)
  let height: Int
  /// フレームの再生位置 (秒)
  let positionSec: Double
  /// 縮小したかどうか
  let scaled: Bool

  /// JS の `CapturedFrame` と同じキーの辞書
  var jsObject: [String: Any] {
    [
      "dataUrl": dataUrl,
      "width": width,
      "height": height,
      "positionSec": positionSec,
      "scaled": scaled,
    ]
  }
}

/// `captureFrame` の失敗。`code` を reject の理由コードとして返す
struct NativeFrameCaptureError: Error {
  let code: String
  let message: String
}

/// AVPlayer 1 個分の再生状態と observer をまとめる。全メンバは main スレッドで扱う。
/// 状態・時計・エラーは `onEvent` へ `state` / `clock` / `error` の名前と JS 向けデータで渡す。
/// `release()` は observer と timer を必ず外す (呼ばないと AVPlayer と Timer が残る)。
final class NativePlayerSession {
  /// JS へ送るイベントの通知先 (イベント名, データ)
  var onEvent: ((String, [String: Any]) -> Void)?

  let player: AVPlayer
  private let item: AVPlayerItem
  private var kvoTokens: [NSKeyValueObservation] = []
  private var notificationTokens: [NSObjectProtocol] = []
  private var clockTimer: Timer?
  /// 診断ログを 2 秒ごとに出すための回数
  private var diagTickCount = 0
  private var lastState: String?
  private var lastErrorCode: String?
  /// 再生を続けたい意思 (バッファ待ちで一時的に止まっても、これが true なら再開する)
  private var wantsPlaying: Bool
  /// 再生速度 (`AVPlayer.defaultRate` は iOS 16 以降のため使わず、再生開始時に適用する)
  private var currentRate: Float = 1
  /// 読み込み完了後に最初に行うシーク位置 (秒)。0 のときはシークしない
  private var pendingStart: Double
  /// 最初の ready 処理 (シークと自動再生) を済ませたか
  private var startedOnce = false
  private var reachedEnd = false
  private var failed = false
  private var released = false
  /// 映像フレームを取り出す出力 (load 時に item へ付け、release で外す)
  private let videoOutput: AVPlayerItemVideoOutput
  /// 字幕 (ARIB 字幕) などの timed metadata (ID3 PRIV) を受け取る出力と、その受け口
  private let metadataOutput = AVPlayerItemMetadataOutput(identifiers: nil)
  private let metadataForwarder = TimedMetadataForwarder()
  /// 直近に取り出したフレームと、その再生位置。再生を止めた後の同じ位置の再取得に使う
  private var lastFrame: (buffer: CVPixelBuffer, sec: Double)?
  /// 画像化に使う CIContext (1 回作って使い回す)
  private lazy var captureContext = CIContext()

  /// - Parameters:
  ///   - item: 再生する AVPlayerItem (AVURLAsset にクッキーを付けたもの)
  ///   - positionSec: 最初に移動する位置 (秒)。0 はシークしない
  ///   - autoplay: 準備できたら再生を始めるか
  init(item: AVPlayerItem, positionSec: Double, autoplay: Bool) {
    self.item = item
    player = AVPlayer(playerItem: item)
    pendingStart = positionSec
    wantsPlaying = autoplay
    // 映像フレームの取り出し口。BGRA で受けて CIImage に渡しやすくする
    let output = AVPlayerItemVideoOutput(pixelBufferAttributes: [
      kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA
    ])
    item.add(output)
    videoOutput = output
    // HLS (fMP4) の emsg に入った ID3 PRIV (ARIB 字幕) を JS へ渡す。JS 側が aribb24.js で描く
    metadataForwarder.onPriv = { [weak self] time, payload in
      self?.onEvent?("timedMetadata", ["time": time, "data": payload.base64EncodedString()])
    }
    metadataOutput.setDelegate(metadataForwarder, queue: .main)
    item.add(metadataOutput)
    observe()
    clockTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
      self?.diagTickCount += 1
      if let self, self.diagTickCount % 2 == 0 { self.diagState("tick") }
      self?.emitClock()
    }
  }

  /// 再生を始める。終端に達していたら先頭から再生する
  func play() {
    wantsPlaying = true
    guard startedOnce else { return }
    if reachedEnd {
      reachedEnd = false
      player.seek(to: .zero)
    }
    startPlayback()
    updateState()
  }

  /// 一時停止する
  func pause() {
    wantsPlaying = false
    player.pause()
    updateState()
  }

  /// 指定位置へ移動する
  /// - Parameter sec: 位置 (秒、0 以上の有限値)
  func seek(_ sec: Double) {
    guard startedOnce else {
      pendingStart = sec
      return
    }
    reachedEnd = false
    player.seek(to: CMTime(seconds: sec, preferredTimescale: 600))
    updateState()
  }

  /// 再生速度を変える。再生中のときは即座に反映する
  /// - Parameter rate: 再生速度 (0 より大きく最大 4)
  func setRate(_ rate: Double) {
    currentRate = Float(rate)
    if wantsPlaying && player.rate != 0 {
      player.rate = currentRate
    }
  }

  /// AVPlayer が公開するライブウィンドウの末尾へ移る。
  func syncLive() {
    guard let range = item.seekableTimeRanges.last?.timeRangeValue else { return }
    player.seek(to: CMTimeRangeGetEnd(range))
  }

  /// プレイヤーの音量を設定する。
  func setVolume(_ volume: Float) {
    player.volume = volume
  }

  /// 選択可能な音声トラック数。
  var audioTrackCount: Int {
    item.asset.mediaSelectionGroup(forMediaCharacteristic: .audible)?.options.count ?? 0
  }

  /// 音声トラックを選ぶ。`AVMediaSelectionGroup` の選択肢の位置で指定する。
  /// 選択肢グループが無い (単一音声) ときは index 0 だけを成功とする
  /// - Parameter index: 音声トラックの位置 (0 始まり)
  /// - Returns: 選べたら true
  func selectAudioTrack(_ index: Int) -> Bool {
    guard let group = item.asset.mediaSelectionGroup(forMediaCharacteristic: .audible) else {
      return index == 0
    }
    guard index >= 0, index < group.options.count else { return false }
    item.select(group.options[index], in: group)
    return true
  }

  /// 実際に再生中か (バッファ待ちで止まっている間は false)
  var isPlaying: Bool {
    player.timeControlStatus == .playing
  }

  /// 利用者が止めた、または終端に達している (背景音声を始めない)
  var isPausedByRequest: Bool {
    !wantsPlaying || reachedEnd
  }

  /// 通知を止めて一時停止する。読み直しの間、PiP を保つために解放を遅らせる場合に使う
  func detach() {
    onEvent = nil
    pause()
  }

  /// 現在の再生時計を返す。取れない値は NSNull
  func clock() -> [String: Any] {
    var durationValue: Any = NSNull()
    if let duration = EpgsNativePlayerSupport.seconds(item.duration), duration > 0 {
      durationValue = duration
    }
    return [
      "positionSec": EpgsNativePlayerSupport.seconds(player.currentTime()) ?? 0,
      "playing": player.timeControlStatus == .playing,
      "buffering": isBuffering,
      "durationSec": durationValue,
    ]
  }

  /// 映像・バッファ・ビットレートの統計を返す。取れない値は NSNull (推測値を入れない)
  func stats() -> [String: Any] {
    let position = EpgsNativePlayerSupport.seconds(player.currentTime()) ?? 0
    let event = item.accessLog()?.events.last
    var formatValue: Any = NSNull()
    let size = item.presentationSize
    if size.width > 0 && size.height > 0 {
      var frameRate: Any = NSNull()
      if let fps = videoTrackFrameRate() { frameRate = fps }
      formatValue = [
        "width": Int(size.width),
        "height": Int(size.height),
        "frameRate": frameRate,
      ]
    }
    var droppedValue: Any = NSNull()
    if let event = event { droppedValue = Int(event.numberOfDroppedVideoFrames) }
    var bitrateValue: Any = NSNull()
    if let value = event?.indicatedBitrate, value > 0 { bitrateValue = value }
    let buffered = EpgsNativePlayerSupport.bufferedSec(
      ranges: item.loadedTimeRanges.map { $0.timeRangeValue }, position: position)
    return [
      "decoderName": NSNull(),
      "videoFormat": formatValue,
      "droppedFrames": droppedValue,
      "totalFrames": NSNull(),
      "bufferedSec": buffered,
      "indicatedBitrate": bitrateValue,
    ]
  }

  /// 現在位置の映像フレームを画像にする。再生は止めない。
  /// 取り出しは main で行い、画像化と符号化は背景で行ってから main へ戻して `completion` を呼ぶ。
  /// 同じ位置を取り直せないとき (再生を止めた直後など) は直前に取ったフレームを使う。
  /// - Parameters:
  ///   - request: 検証済みの形式・画質・縮小幅
  ///   - completion: 成功時はフレーム、失敗時は理由コード (いずれも main で呼ばれる)
  func captureFrame(
    _ request: EpgsNativePlayerSupport.CaptureRequest,
    completion: @escaping (Result<NativeCapturedFrame, NativeFrameCaptureError>) -> Void
  ) {
    guard !released else {
      completion(
        .failure(NativeFrameCaptureError(code: "NOT_LOADED", message: "Player is released")))
      return
    }
    guard item.status == .readyToPlay else {
      completion(
        .failure(NativeFrameCaptureError(code: "NOT_READY", message: "Video is not ready")))
      return
    }
    let requested = player.currentTime()
    let requestedSec = EpgsNativePlayerSupport.seconds(requested) ?? 0
    var displayTime = CMTime.invalid
    let frame: (buffer: CVPixelBuffer, sec: Double)
    if let fresh = videoOutput.copyPixelBuffer(
      forItemTime: requested, itemTimeForDisplay: &displayTime)
    {
      frame = (fresh, EpgsNativePlayerSupport.seconds(displayTime) ?? requestedSec)
      lastFrame = frame
    } else if let cached = lastFrame,
      abs(cached.sec - requestedSec) <= EpgsNativePlayerSupport.frameReuseToleranceSec
    {
      frame = cached
    } else {
      completion(
        .failure(
          NativeFrameCaptureError(
            code: "FRAME_NOT_AVAILABLE", message: "No video frame is available at this position")))
      return
    }

    let size = EpgsNativePlayerSupport.scaledSize(
      sourceWidth: CVPixelBufferGetWidth(frame.buffer),
      sourceHeight: CVPixelBufferGetHeight(frame.buffer),
      maxWidth: request.maxWidth)
    let context = captureContext
    let buffer = frame.buffer
    let positionSec = frame.sec
    DispatchQueue.global(qos: .userInitiated).async {
      let encoded = NativePlayerSession.encodeFrame(
        buffer, context: context, size: size, format: request.format,
        quality: request.quality, positionSec: positionSec)
      DispatchQueue.main.async {
        completion(encoded)
      }
    }
  }

  /// observer と timer を外し、AVPlayer を止めて解放する。何度呼んでもよい
  func release() {
    guard !released else { return }
    released = true
    clockTimer?.invalidate()
    clockTimer = nil
    for token in kvoTokens { token.invalidate() }
    kvoTokens.removeAll()
    for token in notificationTokens { NotificationCenter.default.removeObserver(token) }
    notificationTokens.removeAll()
    player.pause()
    item.remove(videoOutput)
    metadataOutput.setDelegate(nil, queue: nil)
    item.remove(metadataOutput)
    metadataForwarder.onPriv = nil
    lastFrame = nil
    player.replaceCurrentItem(with: nil)
    onEvent = nil
  }

  deinit {
    release()
  }

  /// 映像フレームを画像にして data URL にする。縮小は元の解像度から Lanczos で行う。
  /// 背景スレッドから呼ぶため、main スレッドのメンバには触れない。
  /// - Parameters:
  ///   - buffer: 取り出した映像フレーム (BGRA)
  ///   - context: 画像化に使う CIContext
  ///   - size: 出力寸法 (縮小するかどうか含む)
  ///   - format: 画像形式
  ///   - quality: JPEG の画質 (0 から 1)
  ///   - positionSec: フレームの再生位置
  /// - Returns: 成功時はフレーム、失敗時は `ENCODE_FAILED`
  private static func encodeFrame(
    _ buffer: CVPixelBuffer, context: CIContext,
    size: EpgsNativePlayerSupport.ScaledSize,
    format: EpgsNativePlayerSupport.CaptureImageFormat,
    quality: Double, positionSec: Double
  ) -> Result<NativeCapturedFrame, NativeFrameCaptureError> {
    let encodeFailure = NativeFrameCaptureError(
      code: "ENCODE_FAILED", message: "Failed to encode the video frame")
    var image = CIImage(cvPixelBuffer: buffer)
    if size.scaled {
      let scale = Double(size.width) / Double(CVPixelBufferGetWidth(buffer))
      guard let filter = CIFilter(name: "CILanczosScaleTransform") else {
        return .failure(encodeFailure)
      }
      filter.setValue(image, forKey: kCIInputImageKey)
      filter.setValue(scale, forKey: kCIInputScaleKey)
      filter.setValue(1.0, forKey: kCIInputAspectRatioKey)
      guard let scaled = filter.outputImage else { return .failure(encodeFailure) }
      image = scaled
    }
    guard let cgImage = context.createCGImage(image, from: image.extent) else {
      return .failure(encodeFailure)
    }
    let uiImage = UIImage(cgImage: cgImage)
    let data: Data?
    switch format {
    case .jpeg:
      data = uiImage.jpegData(compressionQuality: CGFloat(quality))
    case .png:
      data = uiImage.pngData()
    }
    guard let bytes = data else { return .failure(encodeFailure) }
    return .success(
      NativeCapturedFrame(
        dataUrl: format.dataURLPrefix + bytes.base64EncodedString(),
        width: cgImage.width,
        height: cgImage.height,
        positionSec: positionSec,
        scaled: size.scaled))
  }

  private var isBuffering: Bool {
    item.status == .unknown || player.timeControlStatus == .waitingToPlayAtSpecifiedRate
      || item.isPlaybackBufferEmpty
  }

  private var currentState: String {
    if failed || item.status == .failed { return "error" }
    if reachedEnd { return "ended" }
    if item.status == .unknown { return "buffering" }
    return isBuffering ? "buffering" : "ready"
  }

  /// 診断用ログ (subsystem `epgs.gateway` / category `player`)。ゲートウェイの `hls` ログと突き合わせて、
  /// AVPlayer が要求を止めた理由 (待機の理由・失敗・stall) を見分ける
  private static let diagLogger = Logger(subsystem: "epgs.gateway", category: "player")

  private func diagState(_ event: String) {
    let ranges = item.loadedTimeRanges.map {
      let r = $0.timeRangeValue
      return String(format: "%.1f+%.1f", r.start.seconds, r.duration.seconds)
    }.joined(separator: ",")
    let reason = player.reasonForWaitingToPlay?.rawValue ?? "-"
    let error = item.error.map { "\(($0 as NSError).domain)/\(($0 as NSError).code)" } ?? "-"
    AppLog.shared.add(
      event == "tick" ? .debug : .info, "player",
      "\(event) tcs=\(player.timeControlStatus.rawValue) wait=\(reason) item=\(item.status.rawValue) empty=\(item.isPlaybackBufferEmpty) keepUp=\(item.isPlaybackLikelyToKeepUp) t=\(String(format: "%.2f", player.currentTime().seconds)) loaded=[\(ranges)] err=\(error)"
    )
    Self.diagLogger.notice(
      "\(event, privacy: .public) tcs=\(self.player.timeControlStatus.rawValue) wait=\(reason, privacy: .public) item=\(self.item.status.rawValue) empty=\(self.item.isPlaybackBufferEmpty) keepUp=\(self.item.isPlaybackLikelyToKeepUp) t=\(self.player.currentTime().seconds, format: .fixed(precision: 2)) loaded=[\(ranges, privacy: .public)] err=\(error, privacy: .public)"
    )
  }

  private func observe() {
    diagState("observe-start")
    NotificationCenter.default.addObserver(
      forName: .AVPlayerItemPlaybackStalled, object: item, queue: .main
    ) { [weak self] _ in self?.diagState("stalled") }
    // 転送の実績 (ビットレート・stall・落としたフレーム)。映像が重い・止まる原因の手がかり
    NotificationCenter.default.addObserver(
      forName: .AVPlayerItemNewAccessLogEntry, object: item, queue: .main
    ) { [weak self] _ in
      guard let self, let event = self.item.accessLog()?.events.last else { return }
      AppLog.shared.add(
        event.numberOfStalls > 0 || event.numberOfDroppedVideoFrames > 0 ? .warn : .debug, "player",
        "accesslog bytes=\(event.numberOfBytesTransferred) segments=\(event.numberOfMediaRequests) indicated=\(Int(event.indicatedBitrate)) observed=\(Int(event.observedBitrate)) switch=\(Int(event.switchBitrate)) stalls=\(event.numberOfStalls) dropped=\(event.numberOfDroppedVideoFrames) serverChanges=\(event.numberOfServerAddressChanges) segDownload=\(String(format: "%.2f", event.transferDuration))s"
      )
    }
    NotificationCenter.default.addObserver(
      forName: .AVPlayerItemNewErrorLogEntry, object: item, queue: .main
    ) { [weak self] _ in
      guard let self, let event = self.item.errorLog()?.events.last else { return }
      AppLog.shared.add(
        .warn, "player",
        "errorlog code=\(event.errorStatusCode) domain=\(event.errorDomain) comment=\(event.errorComment ?? "-") uri=\(event.uri ?? "-")"
      )
      Self.diagLogger.notice(
        "errorlog code=\(event.errorStatusCode) domain=\(event.errorDomain, privacy: .public) comment=\(event.errorComment ?? "-", privacy: .public) uri=\(event.uri ?? "-", privacy: .public)"
      )
    }
    kvoTokens.append(
      item.observe(\.status, options: [.new]) { [weak self] item, _ in
        DispatchQueue.main.async { self?.itemStatusChanged(item) }
      })
    kvoTokens.append(
      item.observe(\.presentationSize, options: [.new]) { [weak self] item, _ in
        AppLog.shared.add(
          .info, "player",
          "presentationSize=\(Int(item.presentationSize.width))x\(Int(item.presentationSize.height))"
        )
        _ = self
      })
    kvoTokens.append(
      player.observe(\.rate, options: [.new]) { player, _ in
        AppLog.shared.add(.debug, "player", "rate=\(player.rate)")
      })
    kvoTokens.append(
      player.observe(\.isExternalPlaybackActive, options: [.new]) { player, _ in
        AppLog.shared.add(.info, "player", "externalPlayback=\(player.isExternalPlaybackActive)")
      })
    kvoTokens.append(
      item.observe(\.isPlaybackBufferEmpty, options: [.new]) { [weak self] _, _ in
        DispatchQueue.main.async { self?.updateState() }
      })
    kvoTokens.append(
      player.observe(\.timeControlStatus, options: [.new]) { [weak self] _, _ in
        DispatchQueue.main.async {
          self?.diagState("timeControl")
          self?.updateState()
        }
      })
    let center = NotificationCenter.default
    notificationTokens.append(
      center.addObserver(
        forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main
      ) { [weak self] _ in
        AppLog.shared.add(.info, "player", "didPlayToEnd")
        self?.reachedEnd = true
        self?.updateState()
      })
    notificationTokens.append(
      center.addObserver(
        forName: .AVPlayerItemFailedToPlayToEndTime, object: item, queue: .main
      ) { [weak self] notification in
        let error = notification.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error
        self?.emitError(error)
      })
  }

  private func itemStatusChanged(_ item: AVPlayerItem) {
    guard !released else { return }
    diagState("itemStatus")
    switch item.status {
    case .readyToPlay:
      startIfReady()
    case .failed:
      failed = true
      emitError(item.error)
    default:
      break
    }
    updateState()
  }

  /// 準備できた最初の 1 回だけ、保留中のシークと自動再生を行う
  private func startIfReady() {
    guard !startedOnce else { return }
    startedOnce = true
    if pendingStart > 0 {
      let start = pendingStart
      pendingStart = 0
      player.seek(to: CMTime(seconds: start, preferredTimescale: 600)) { [weak self] _ in
        DispatchQueue.main.async {
          guard let self = self, !self.released else { return }
          if self.wantsPlaying { self.startPlayback() }
          self.updateState()
        }
      }
    } else if wantsPlaying {
      startPlayback()
    }
  }

  /// 再生を始める。`play()` は速度を 1 へ戻すため、設定済みの速度を後から掛け直す
  private func startPlayback() {
    player.play()
    if currentRate != 1 {
      player.rate = currentRate
    }
  }

  private func updateState() {
    guard !released else { return }
    let state = currentState
    guard state != lastState else { return }
    lastState = state
    onEvent?("state", ["state": state])
  }

  private func emitError(_ error: Error?) {
    guard !released else { return }
    failed = true
    let code = EpgsNativePlayerSupport.errorCode(error)
    AppLog.shared.add(.error, "player", "error \(code): \(error?.localizedDescription ?? "-")")
    // 同じエラーを何度も送らない (state 通知は updateState で別に行う)
    if lastErrorCode != code {
      lastErrorCode = code
      onEvent?("error", ["code": code, "message": error?.localizedDescription ?? code])
    }
    updateState()
  }

  private func emitClock() {
    guard !released else { return }
    onEvent?("clock", clock())
  }

  private func videoTrackFrameRate() -> Double? {
    guard let track = item.asset.tracks(withMediaType: .video).first else { return nil }
    let rate = Double(track.nominalFrameRate)
    return rate > 0 ? rate : nil
  }
}

/// AVPlayerItemMetadataOutput から ID3 PRIV (字幕など) を取り出して渡す。
/// AVFoundation は PRIV の owner と private data を分けて持つため、JS が扱いやすい
/// 「owner + 0x00 + private data」の形に連結して渡す (Android の ID3 タグ全体と同じく、JS 側で分解する)。
final class TimedMetadataForwarder: NSObject, AVPlayerItemMetadataOutputPushDelegate {
  /// - Parameters: (再生時刻の秒, PRIV の中身)
  var onPriv: ((Double, Data) -> Void)?

  func metadataOutput(
    _ output: AVPlayerItemMetadataOutput,
    didOutputTimedMetadataGroups groups: [AVTimedMetadataGroup],
    from track: AVPlayerItemTrack?
  ) {
    for group in groups {
      let time = group.timeRange.start.seconds
      guard time.isFinite else { continue }
      for item in group.items where item.identifier == .id3MetadataPrivate {
        guard let data = item.dataValue else { continue }
        let owner = (item.extraAttributes?[.info] as? String) ?? ""
        var payload = Data(owner.utf8)
        payload.append(0)
        payload.append(data)
        onPriv?(time, payload)
      }
    }
  }
}

/// 再生中の HLS 配信へ、停止タイマーの更新 (keep) を一定間隔で送り続ける。
/// サーバーは 15 秒間 keep が来ないと配信を止める。keep は JS (WebView) からも送るが、アプリが背景・PiP に回ると
/// WebView の JS が止まるため、PiP の映像や音声が約 15 秒で切れる。ネイティブ側でも送り、JS が止まっても配信を保つ。
final class NativeStreamKeeper {
  /// keep の送信間隔 (秒)。サーバーの停止タイマー (15 秒) より十分短くする
  static let interval: TimeInterval = 5

  private let url: URL
  private let cookieHeader: [String: String]
  private let session: URLSession
  private var timer: Timer?

  /// - Parameters:
  ///   - origin: ゲートウェイの origin (`http://127.0.0.1:<port>`)
  ///   - streamId: 配信 ID
  ///   - cookie: ゲートウェイの認証 Cookie
  init?(origin: String, streamId: Int, cookie: HTTPCookie) {
    guard let url = URL(string: origin + "/api/streams/\(streamId)/keep") else { return nil }
    self.url = url
    cookieHeader = HTTPCookie.requestHeaderFields(with: [cookie])
    session = URLSession(configuration: .ephemeral)
  }

  /// 送信を始める (すぐに 1 回送り、以後は一定間隔)
  func start() {
    stop()
    send()
    timer = Timer.scheduledTimer(withTimeInterval: NativeStreamKeeper.interval, repeats: true) {
      [weak self] _ in
      self?.send()
    }
  }

  /// 送信を止める。何度呼んでもよい
  func stop() {
    timer?.invalidate()
    timer = nil
  }

  private func send() {
    var request = URLRequest(url: url)
    request.httpMethod = "PUT"
    for (name, value) in cookieHeader { request.setValue(value, forHTTPHeaderField: name) }
    // 失敗しても次の周期で再送する。応答は使わない
    session.dataTask(with: request).resume()
  }

  deinit {
    stop()
    session.invalidateAndCancel()
  }
}
