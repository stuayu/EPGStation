package io.github.stuayu.epgstation

import android.app.ActivityManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import android.webkit.WebView
import androidx.core.content.pm.PackageInfoCompat

/**
 * 端末・アプリの状態の変化 (メモリ・発熱・省電力・Doze・電池・音声経路・回線) をアプリ内ログへ残す。
 *
 * 不具合の調査で「その時、端末側で何が起きていたか」を後から追えるようにするためのもの。 値は状態の名前と数値だけで、利用者のデータ・認証値は含めない。
 */
object AppEnvironmentLog {
    private var started = false
    private var lastBatteryLogMs = 0L

    /** 一度だけ監視を始める。MainActivity.onCreate から呼ぶ。 */
    fun start(context: Context) {
        if (started) return
        started = true
        val app = context.applicationContext
        AppLog.i("app", "launch ${snapshot(app)}")

        val power = app.getSystemService(PowerManager::class.java)
        if (Build.VERSION.SDK_INT >= 29 && power != null) {
            power.addThermalStatusListener(app.mainExecutor) { status ->
                AppLog.add(
                    if (status >= PowerManager.THERMAL_STATUS_SEVERE) AppLog.Level.WARN
                    else AppLog.Level.INFO,
                    "device",
                    "thermalStatus=${thermalName(status)}",
                )
            }
        }
        val receiver =
            object : BroadcastReceiver() {
                override fun onReceive(ctx: Context, intent: Intent) {
                    when (intent.action) {
                        PowerManager.ACTION_POWER_SAVE_MODE_CHANGED ->
                            AppLog.i("device", "powerSaveMode=${power?.isPowerSaveMode}")
                        PowerManager.ACTION_DEVICE_IDLE_MODE_CHANGED ->
                            AppLog.i("device", "dozeIdle=${power?.isDeviceIdleMode}")
                        Intent.ACTION_BATTERY_CHANGED -> logBattery(intent)
                        AudioManager.ACTION_AUDIO_BECOMING_NOISY ->
                            AppLog.w("audio", "becomingNoisy (イヤホン・Bluetooth が外れた)")
                        Intent.ACTION_SCREEN_OFF -> AppLog.i("device", "screen off")
                        Intent.ACTION_SCREEN_ON -> AppLog.i("device", "screen on")
                        Intent.ACTION_USER_PRESENT -> AppLog.i("device", "user present (unlocked)")
                    }
                }
            }
        val filter =
            IntentFilter().apply {
                addAction(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED)
                addAction(PowerManager.ACTION_DEVICE_IDLE_MODE_CHANGED)
                addAction(Intent.ACTION_BATTERY_CHANGED)
                addAction(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
                addAction(Intent.ACTION_SCREEN_OFF)
                addAction(Intent.ACTION_SCREEN_ON)
                addAction(Intent.ACTION_USER_PRESENT)
            }
        try {
            if (Build.VERSION.SDK_INT >= 33)
                app.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
            else app.registerReceiver(receiver, filter)
        } catch (e: Exception) {
            AppLog.w("app", "environment receiver unavailable: ${e.javaClass.simpleName}")
        }

        val audio = app.getSystemService(AudioManager::class.java)
        audio?.registerAudioDeviceCallback(
            object : AudioDeviceCallback() {
                override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>) {
                    AppLog.i("audio", "devices added ${added.joinToString { deviceName(it) }}")
                }

                override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>) {
                    AppLog.i("audio", "devices removed ${removed.joinToString { deviceName(it) }}")
                }
            },
            null,
        )
    }

    /** 回線の状態 (Wi-Fi / モバイル / VPN、検証済みか、従量課金か、帯域の目安) を 1 行にする。 */
    fun describeNetwork(capabilities: NetworkCapabilities?): String {
        if (capabilities == null) return "none"
        val transports =
            listOf(
                    NetworkCapabilities.TRANSPORT_WIFI to "wifi",
                    NetworkCapabilities.TRANSPORT_CELLULAR to "cellular",
                    NetworkCapabilities.TRANSPORT_ETHERNET to "ethernet",
                    NetworkCapabilities.TRANSPORT_VPN to "vpn",
                    NetworkCapabilities.TRANSPORT_BLUETOOTH to "bluetooth",
                )
                .filter { capabilities.hasTransport(it.first) }
                .joinToString(",") { it.second }
        val validated = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
        val metered = !capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
        return "transports=$transports validated=$validated metered=$metered " +
            "down=${capabilities.linkDownstreamBandwidthKbps}kbps up=${capabilities.linkUpstreamBandwidthKbps}kbps"
    }

    /** 回線の現在の状態。起動時と変化の記録に使う。 */
    fun currentNetwork(context: Context): String {
        val manager =
            context.getSystemService(ConnectivityManager::class.java) ?: return "unavailable"
        val network = manager.activeNetwork ?: return "none"
        return describeNetwork(manager.getNetworkCapabilities(network))
    }

    private fun logBattery(intent: Intent) {
        val now = System.currentTimeMillis()
        // 電池の通知は頻繁なので、1 分に 1 回までにする
        if (now - lastBatteryLogMs < 60_000) return
        lastBatteryLogMs = now
        val level = intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
        val scale = intent.getIntExtra(BatteryManager.EXTRA_SCALE, 100)
        val status = intent.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
        val temperature = intent.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0) / 10.0
        AppLog.d(
            "device",
            "battery level=${if (level < 0) "-" else (level * 100 / scale)}% status=$status temperature=${temperature}C",
        )
    }

    private fun snapshot(context: Context): String {
        val manager = context.getSystemService(ActivityManager::class.java)
        val info = ActivityManager.MemoryInfo()
        manager?.getMemoryInfo(info)
        val version =
            try {
                val pkg = context.packageManager.getPackageInfo(context.packageName, 0)
                "${pkg.versionName}(${PackageInfoCompat.getLongVersionCode(pkg)})"
            } catch (_: Exception) {
                "-"
            }
        val webView =
            try {
                if (Build.VERSION.SDK_INT >= 26) WebView.getCurrentWebViewPackage()?.versionName
                else null
            } catch (_: Exception) {
                null
            }
        return "app=$version os=Android ${Build.VERSION.RELEASE}(API ${Build.VERSION.SDK_INT}) " +
            "device=${Build.MANUFACTURER} ${Build.MODEL} abi=${Build.SUPPORTED_ABIS.firstOrNull() ?: "-"} " +
            "memClass=${manager?.memoryClass ?: "-"}MB totalMem=${info.totalMem / 1_048_576}MB " +
            "lowMemory=${info.lowMemory} webView=${webView ?: "-"} network=${currentNetwork(context)}"
    }

    private fun thermalName(status: Int): String =
        when (status) {
            PowerManager.THERMAL_STATUS_NONE -> "none"
            PowerManager.THERMAL_STATUS_LIGHT -> "light"
            PowerManager.THERMAL_STATUS_MODERATE -> "moderate"
            PowerManager.THERMAL_STATUS_SEVERE -> "severe"
            PowerManager.THERMAL_STATUS_CRITICAL -> "critical"
            PowerManager.THERMAL_STATUS_EMERGENCY -> "emergency"
            PowerManager.THERMAL_STATUS_SHUTDOWN -> "shutdown"
            else -> "unknown($status)"
        }

    private fun deviceName(device: AudioDeviceInfo): String = "type=${device.type}"
}
