import AVFoundation
import Capacitor
import EPGSGateway
import MediaPlayer
import UIKit

@objc(EpgsBackgroundAudio)
final class EpgsBackgroundAudio: CAPInstancePlugin, CAPBridgedPlugin {
  let identifier = "EpgsBackgroundAudio"
  let jsName = "EpgsBackgroundAudio"
  let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "setPlaybackContext", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "setPlaybackPaused", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "updatePosition", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "clearPlaybackContext", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "setOptions", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getStats", returnType: CAPPluginReturnPromise),
  ]

  private struct Context {
    var kind: String
    var audioPath: String
    var position: Double
    var title: String
    var subtitle: String?
  }
  private let gateway: Gateway
  private let origin: String
  private var context: Context?
  private var enabled = true
  // 0 は原音 (bitrate を付けず、サーバが再エンコードしない)
  private var bitrate = 0
  private var player: AVPlayer?
  private var observation: NSKeyValueObservation?
  private var timeout: DispatchWorkItem?
  private var audioOnly = false
  private var webPlayerPaused = false
  private var startPosition = 0.0
  private var interruptedWhilePlaying = false
  /// 背景音声のために audio session を有効にしたか (自分で始めた場合だけ無効にする)
  private var activatedSession = false
  /// 背景移行後に背景音声へ切り替える予約 (PiP の開始を待つため)
  private var backgroundTransportWork: DispatchWorkItem?
  private var commandTokens: [(MPRemoteCommand, Any)] = []

  init(gateway: Gateway, origin: String) {
    self.gateway = gateway
    self.origin = origin
    super.init()
    NotificationCenter.default.addObserver(
      self, selector: #selector(pipStopped(_:)),
      name: EpgsNativePlayer.pipDidStopNotification, object: nil)
    NotificationCenter.default.addObserver(
      self, selector: #selector(interruption(_:)),
      name: AVAudioSession.interruptionNotification, object: nil)
    NotificationCenter.default.addObserver(
      self, selector: #selector(routeChanged(_:)),
      name: AVAudioSession.routeChangeNotification, object: nil)
    let commands = MPRemoteCommandCenter.shared()
    commandTokens.append(
      (
        commands.playCommand,
        commands.playCommand.addTarget { [weak self] _ in
          DispatchQueue.main.async {
            guard let self = self else { return }
            if let player = self.player {
              player.play()
            } else if self.audioOnly {
              self.enterBackground()
            }
          }
          return .success
        }
      ))
    commandTokens.append(
      (
        commands.pauseCommand,
        commands.pauseCommand.addTarget { [weak self] _ in
          DispatchQueue.main.async { self?.player?.pause() }
          return .success
        }
      ))
    commandTokens.append(
      (
        commands.stopCommand,
        commands.stopCommand.addTarget { [weak self] _ in
          DispatchQueue.main.async { self?.stopTransport() }
          return .success
        }
      ))
  }

  deinit {
    NotificationCenter.default.removeObserver(self)
    for (command, token) in commandTokens { command.removeTarget(token) }
  }

  @objc func setPlaybackContext(_ call: CAPPluginCall) {
    guard let kind = call.getString("kind"), ["live", "recorded"].contains(kind),
      let path = call.getString("audioPath"), path.hasPrefix("/api/streams/"),
      let title = call.getString("title")
    else {
      call.reject("Invalid playback context")
      return
    }
    let value = Context(
      kind: kind, audioPath: path, position: max(0, call.getDouble("positionSec") ?? 0),
      title: title, subtitle: call.getString("subtitle"))
    DispatchQueue.main.async {
      self.context = value
      call.resolve()
    }
  }

  @objc func updatePosition(_ call: CAPPluginCall) {
    guard let position = call.getDouble("positionSec"), position.isFinite else {
      call.reject("Invalid position")
      return
    }
    DispatchQueue.main.async {
      self.context?.position = max(0, position)
      call.resolve()
    }
  }

  @objc func setPlaybackPaused(_ call: CAPPluginCall) {
    guard let paused = call.getBool("paused") else {
      call.reject("Invalid playback paused state")
      return
    }
    DispatchQueue.main.async {
      self.webPlayerPaused = paused
      call.resolve()
    }
  }

  @objc func clearPlaybackContext(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      self.context = nil
      self.webPlayerPaused = false
      self.stop()
      call.resolve()
    }
  }

  @objc func setOptions(_ call: CAPPluginCall) {
    guard let enabled = call.getBool("enabled"), let bitrate = call.getInt("bitrate"),
      [0, 64, 96, 128, 192].contains(bitrate)
    else {
      call.reject("Invalid options")
      return
    }
    DispatchQueue.main.async {
      self.enabled = enabled
      self.bitrate = bitrate
      if !enabled { self.stop() }
      call.resolve()
    }
  }

  @objc func getStats(_ call: CAPPluginCall) {
    gateway.getTrafficStats { stats in
      DispatchQueue.main.async {
        call.resolve([
          "videoBytes": stats.videoBytes, "audioBytes": stats.audioBytes,
          "otherBytes": stats.otherBytes, "audioOnly": self.audioOnly,
        ])
      }
    }
  }

  func enterBackground() {
    AppLog.shared.add(
      .info, "audio",
      "enterBackground enabled=\(enabled) hasContext=\(context != nil) suppressedByPip=\(EpgsNativePlayer.suppressesBackgroundAudio)"
    )
    // PiP 中 (または PiP へ自動で入る直前) は映像プレイヤーの PiP が再生を続けるので、すぐには切り替えない。
    // PiP が始まらなかったときだけ、2 秒後に背景音声へ切り替える
    if EpgsNativePlayer.suppressesBackgroundAudio {
      scheduleBackgroundTransport()
      return
    }
    startBackgroundTransport()
  }

  /// PiP の見込みがあるとき、2 秒後も PiP 中でなければ背景音声へ切り替える予約を入れる
  private func scheduleBackgroundTransport() {
    backgroundTransportWork?.cancel()
    let work = DispatchWorkItem { [weak self] in
      guard let self = self else { return }
      self.backgroundTransportWork = nil
      guard !EpgsNativePlayer.isPictureInPictureActive else { return }
      self.startBackgroundTransport()
    }
    backgroundTransportWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 2, execute: work)
  }

  /// PiP が閉じられたとき、アプリが背景に留まっていれば背景音声へ切り替える
  @objc private func pipStopped(_ notification: Notification) {
    DispatchQueue.main.async {
      guard UIApplication.shared.applicationState == .background else { return }
      self.backgroundTransportWork?.cancel()
      self.backgroundTransportWork = nil
      self.startBackgroundTransport()
    }
  }

  /// 背景音声の再生を始める (既に再生中・設定無効・context 無しのときは何もしない)
  private func startBackgroundTransport() {
    // 一時停止してホームへ戻ったときは鳴らさない (audioOnly 中の再生操作は通す)
    if !audioOnly && (EpgsNativePlayer.isPlaybackPaused || webPlayerPaused) {
      AppLog.shared.add(.info, "audio", "startBackgroundTransport skipped: player paused")
      return
    }
    guard enabled, let context = context,
      player == nil,
      var components = URLComponents(string: origin + context.audioPath),
      components.scheme == "http", components.host == "127.0.0.1",
      let cookie = HTTPCookie(properties: [
        .domain: "127.0.0.1", .path: "/", .name: "epgs_gw", .value: gateway.secret,
      ])
    else {
      AppLog.shared.add(
        .debug, "audio",
        "startBackgroundTransport skipped enabled=\(enabled) hasContext=\(context != nil) playing=\(player != nil)"
      )
      return
    }
    var query = (components.queryItems ?? []).filter { $0.name != "ss" && $0.name != "bitrate" }
    if bitrate > 0 {
      query.append(URLQueryItem(name: "bitrate", value: String(bitrate)))
    }
    if context.kind == "recorded" {
      // サーバの ss は整数秒
      query.append(URLQueryItem(name: "ss", value: String(Int(context.position.rounded(.down)))))
    }
    components.queryItems = query
    guard let url = components.url else { return }
    do {
      try AVAudioSession.sharedInstance().setCategory(.playback)
      try AVAudioSession.sharedInstance().setActive(true)
      activatedSession = true
    } catch {
      AppLog.shared.add(
        .error, "audio",
        "audio session activation failed: \((error as NSError).domain)/\((error as NSError).code)")
      return
    }
    AppLog.shared.add(
      .info, "audio",
      "audio-only start kind=\(context.kind) bitrate=\(bitrate) position=\(Int(context.position))")
    startPosition = context.position
    let asset = AVURLAsset(url: url, options: [AVURLAssetHTTPCookiesKey: [cookie]])
    let player = AVPlayer(playerItem: AVPlayerItem(asset: asset))
    self.player = player
    observation = player.observe(\.timeControlStatus, options: [.new]) {
      [weak self, weak player] _, _ in
      DispatchQueue.main.async {
        guard let self = self, let player = player, self.player === player,
          player.timeControlStatus == .playing
        else { return }
        self.timeout?.cancel()
        self.timeout = nil
        if !self.audioOnly {
          AppLog.shared.add(.info, "audio", "audio-only playing")
          self.audioOnly = true
          self.gateway.disconnectVideoStreams()
          self.updateNowPlaying()
          NotificationCenter.default.post(
            name: EpgsNativePlayer.audioOnlyDidStartNotification, object: nil)
          self.notifyListeners("audioOnlyStarted", data: [:])
        }
      }
    }
    let timeout = DispatchWorkItem { [weak self] in
      guard let self = self else { return }
      AppLog.shared.add(
        .warn, "audio", "audio-only start timeout (10s) audioOnly=\(self.audioOnly)")
      if self.audioOnly { self.stopTransport() } else { self.stop() }
    }
    self.timeout = timeout
    DispatchQueue.main.asyncAfter(deadline: .now() + 10, execute: timeout)
    player.play()
  }

  func enterForeground() {
    AppLog.shared.add(.info, "audio", "enterForeground audioOnly=\(audioOnly)")
    // 背景へ移行する予約中に前面へ戻ったら、背景音声への切替はしない
    backgroundTransportWork?.cancel()
    backgroundTransportWork = nil
    let wasAudioOnly = audioOnly
    let position = startPosition + max(0, player?.currentTime().seconds.finiteOrZero ?? 0)
    let isRecorded = context?.kind == "recorded"
    // 背景音声を停止していたら、映像も停止したまま戻す
    let paused = player.map { $0.rate == 0 } ?? true
    stop()
    if wasAudioOnly {
      var data: [String: Any] = ["paused": paused]
      if isRecorded { data["positionSec"] = position }
      notifyListeners("resumeVideo", data: data, retainUntilConsumed: true)
    }
  }

  private func stopTransport() {
    AppLog.shared.add(.info, "audio", "stopTransport")
    if let player = player {
      startPosition += max(0, player.currentTime().seconds.finiteOrZero)
      context?.position = startPosition
    }
    timeout?.cancel()
    timeout = nil
    observation = nil
    player?.pause()
    player?.replaceCurrentItem(with: nil)
    player = nil
  }

  func stop() {
    stopTransport()
    audioOnly = false
    MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    if activatedSession {
      activatedSession = false
      try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
  }

  private func updateNowPlaying() {
    guard let context = context else { return }
    var info: [String: Any] = [MPMediaItemPropertyTitle: context.title]
    if let subtitle = context.subtitle { info[MPMediaItemPropertyArtist] = subtitle }
    MPNowPlayingInfoCenter.default().nowPlayingInfo = info
  }

  @objc private func interruption(_ notification: Notification) {
    guard let raw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
      let type = AVAudioSession.InterruptionType(rawValue: raw)
    else { return }
    let rawOptions = notification.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
    DispatchQueue.main.async {
      if type == .began {
        self.interruptedWhilePlaying = self.player.map { $0.rate != 0 } ?? false
        self.player?.pause()
      } else if type == .ended {
        if self.interruptedWhilePlaying
          && AVAudioSession.InterruptionOptions(rawValue: rawOptions).contains(.shouldResume)
        {
          try? AVAudioSession.sharedInstance().setActive(true)
          self.player?.play()
        }
        self.interruptedWhilePlaying = false
      }
    }
  }

  @objc private func routeChanged(_ notification: Notification) {
    guard let raw = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
      AVAudioSession.RouteChangeReason(rawValue: raw) == .oldDeviceUnavailable
    else { return }
    DispatchQueue.main.async {
      self.stopTransport()
      self.interruptedWhilePlaying = false
    }
  }
}

extension Double {
  fileprivate var finiteOrZero: Double { isFinite ? self : 0 }
}
