import AVFoundation
import EPGSGateway
import Network
import UIKit

/// 端末・アプリの状態の変化 (前面/背景・メモリ・発熱・省電力・電池・回線・向き・音声の割り込みと経路) を
/// アプリ内ログへ残す。不具合の調査で「その時、端末側で何が起きていたか」を後から追えるようにするためのもの。
/// 値は状態の名前と数値だけで、利用者のデータ・認証値は含めない。
final class AppEnvironmentLog {
  static let shared = AppEnvironmentLog()
  private var started = false
  private var pathMonitor: NWPathMonitor?
  private var lastPath = ""

  /// 一度だけ監視を始める。`AppDelegate.didFinishLaunching` から呼ぶ
  func start() {
    guard !started else { return }
    started = true
    let center = NotificationCenter.default
    let log = AppLog.shared

    log.add(.info, "app", "launch \(snapshot())")

    // 前面 / 背景
    for (name, label) in [
      (UIApplication.didBecomeActiveNotification, "didBecomeActive"),
      (UIApplication.willResignActiveNotification, "willResignActive"),
      (UIApplication.didEnterBackgroundNotification, "didEnterBackground"),
      (UIApplication.willEnterForegroundNotification, "willEnterForeground"),
      (UIApplication.willTerminateNotification, "willTerminate"),
      (UIApplication.protectedDataWillBecomeUnavailableNotification, "screenLocking"),
      (UIApplication.protectedDataDidBecomeAvailableNotification, "screenUnlocked"),
    ] {
      center.addObserver(forName: name, object: nil, queue: .main) { _ in
        log.add(
          .info, "app", "\(label) state=\(Self.stateName(UIApplication.shared.applicationState))")
      }
    }
    // メモリ不足。WebContent や再生が落ちる前触れになる
    center.addObserver(
      forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: .main
    ) { _ in
      log.add(.error, "app", "memory warning \(Self.memoryText())")
    }
    // 発熱・省電力 (どちらも映像の復号や通信が遅くなる原因になる)
    center.addObserver(
      forName: ProcessInfo.thermalStateDidChangeNotification, object: nil, queue: .main
    ) { _ in
      let state = ProcessInfo.processInfo.thermalState
      log.add(
        state.rawValue >= 2 ? .warn : .info, "device", "thermalState=\(Self.thermalName(state))")
    }
    center.addObserver(forName: .NSProcessInfoPowerStateDidChange, object: nil, queue: .main) { _ in
      log.add(.info, "device", "lowPowerMode=\(ProcessInfo.processInfo.isLowPowerModeEnabled)")
    }
    // 電池・向き
    UIDevice.current.isBatteryMonitoringEnabled = true
    center.addObserver(
      forName: UIDevice.batteryStateDidChangeNotification, object: nil, queue: .main
    ) { _ in
      log.add(.info, "device", "battery \(Self.batteryText())")
    }
    UIDevice.current.beginGeneratingDeviceOrientationNotifications()
    center.addObserver(
      forName: UIDevice.orientationDidChangeNotification, object: nil, queue: .main
    ) { _ in
      log.add(.debug, "device", "orientation=\(UIDevice.current.orientation.rawValue)")
    }
    // 画面収録・ミラーリング (録画画面で映像が黒くなる原因になりうる)
    center.addObserver(forName: UIScreen.capturedDidChangeNotification, object: nil, queue: .main) {
      _ in
      log.add(.info, "device", "screenCaptured=\(UIScreen.main.isCaptured)")
    }

    // 音声セッション: 割り込み (通話・Siri・他アプリ)・経路の変化 (イヤホン・Bluetooth)・メディアサービスの再起動
    let session = AVAudioSession.sharedInstance()
    center.addObserver(
      forName: AVAudioSession.interruptionNotification, object: session, queue: .main
    ) { n in
      let type = (n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt) ?? 99
      let options = (n.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt) ?? 0
      let reason =
        (n.userInfo?[AVAudioSessionInterruptionReasonKey] as? UInt).map(String.init) ?? "-"
      log.add(
        .warn, "audio",
        "interruption type=\(type == 1 ? "began" : type == 0 ? "ended" : "?") shouldResume=\(options & 1 == 1) reason=\(reason)"
      )
    }
    center.addObserver(
      forName: AVAudioSession.routeChangeNotification, object: session, queue: .main
    ) { n in
      let reason = (n.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt) ?? 0
      log.add(.info, "audio", "routeChange reason=\(reason) \(Self.routeText())")
    }
    center.addObserver(
      forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: .main
    ) { _ in
      log.add(.error, "audio", "mediaServicesWereReset")
    }
    center.addObserver(
      forName: AVAudioSession.silenceSecondaryAudioHintNotification, object: session, queue: .main
    ) { n in
      log.add(
        .debug, "audio",
        "silenceSecondaryAudioHint type=\(String(describing: n.userInfo?[AVAudioSessionSilenceSecondaryAudioHintTypeKey]))"
      )
    }

    // 回線 (Wi-Fi / モバイル / VPN の切り替わり)
    let monitor = NWPathMonitor()
    monitor.pathUpdateHandler = { [weak self] path in
      let text = Self.pathText(path)
      DispatchQueue.main.async {
        guard let self = self, text != self.lastPath else { return }
        self.lastPath = text
        log.add(path.status == .satisfied ? .info : .warn, "net", "path \(text)")
      }
    }
    monitor.start(queue: DispatchQueue(label: "epgs.envlog.path"))
    pathMonitor = monitor
  }

  /// 起動時の端末・アプリの状態
  private func snapshot() -> String {
    let device = UIDevice.current
    let info = Bundle.main.infoDictionary
    let version = info?["CFBundleShortVersionString"] as? String ?? "-"
    let build = info?["CFBundleVersion"] as? String ?? "-"
    return
      "app=\(version)(\(build)) os=\(device.systemName) \(device.systemVersion) model=\(device.model) idiom=\(device.userInterfaceIdiom.rawValue) mem=\(ProcessInfo.processInfo.physicalMemory / 1_048_576)MB cores=\(ProcessInfo.processInfo.activeProcessorCount) thermal=\(Self.thermalName(ProcessInfo.processInfo.thermalState)) lowPower=\(ProcessInfo.processInfo.isLowPowerModeEnabled) locale=\(Locale.current.identifier)"
  }

  private static func stateName(_ state: UIApplication.State) -> String {
    switch state {
    case .active: return "active"
    case .inactive: return "inactive"
    case .background: return "background"
    @unknown default: return "unknown"
    }
  }

  private static func thermalName(_ state: ProcessInfo.ThermalState) -> String {
    switch state {
    case .nominal: return "nominal"
    case .fair: return "fair"
    case .serious: return "serious"
    case .critical: return "critical"
    @unknown default: return "unknown"
    }
  }

  private static func batteryText() -> String {
    let device = UIDevice.current
    let state: String
    switch device.batteryState {
    case .charging: state = "charging"
    case .full: state = "full"
    case .unplugged: state = "unplugged"
    default: state = "unknown"
    }
    return "level=\(Int(device.batteryLevel * 100))% state=\(state)"
  }

  private static func routeText() -> String {
    let outputs = AVAudioSession.sharedInstance().currentRoute.outputs.map { $0.portType.rawValue }
    return "outputs=\(outputs.joined(separator: ","))"
  }

  private static func pathText(_ path: NWPath) -> String {
    var interfaces: [String] = []
    for (type, name) in [
      (NWInterface.InterfaceType.wifi, "wifi"), (.cellular, "cellular"),
      (.wiredEthernet, "ethernet"), (.other, "other"),
    ] where path.usesInterfaceType(type) {
      interfaces.append(name)
    }
    return
      "status=\(path.status) interfaces=\(interfaces.joined(separator: ",")) expensive=\(path.isExpensive) constrained=\(path.isConstrained) ipv4=\(path.supportsIPv4) ipv6=\(path.supportsIPv6)"
  }

  /// アプリの使用メモリ (おおよそ)
  private static func memoryText() -> String {
    var info = mach_task_basic_info()
    var count = mach_msg_type_number_t(MemoryLayout<mach_task_basic_info>.size) / 4
    let result = withUnsafeMutablePointer(to: &info) {
      $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
        task_info(mach_task_self_, task_flavor_t(MACH_TASK_BASIC_INFO), $0, &count)
      }
    }
    guard result == KERN_SUCCESS else { return "resident=-" }
    return "resident=\(info.resident_size / 1_048_576)MB"
  }
}
