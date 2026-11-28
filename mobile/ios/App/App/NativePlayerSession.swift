import AVFoundation
import Foundation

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

  /// - Parameters:
  ///   - item: 再生する AVPlayerItem (AVURLAsset にクッキーを付けたもの)
  ///   - positionSec: 最初に移動する位置 (秒)。0 はシークしない
  ///   - autoplay: 準備できたら再生を始めるか
  init(item: AVPlayerItem, positionSec: Double, autoplay: Bool) {
    self.item = item
    player = AVPlayer(playerItem: item)
    pendingStart = positionSec
    wantsPlaying = autoplay
    observe()
    clockTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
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
    player.replaceCurrentItem(with: nil)
    onEvent = nil
  }

  deinit {
    release()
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

  private func observe() {
    kvoTokens.append(
      item.observe(\.status, options: [.new]) { [weak self] item, _ in
        DispatchQueue.main.async { self?.itemStatusChanged(item) }
      })
    kvoTokens.append(
      item.observe(\.isPlaybackBufferEmpty, options: [.new]) { [weak self] _, _ in
        DispatchQueue.main.async { self?.updateState() }
      })
    kvoTokens.append(
      player.observe(\.timeControlStatus, options: [.new]) { [weak self] _, _ in
        DispatchQueue.main.async { self?.updateState() }
      })
    let center = NotificationCenter.default
    notificationTokens.append(
      center.addObserver(
        forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main
      ) { [weak self] _ in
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
