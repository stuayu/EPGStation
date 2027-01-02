package io.github.stuayu.epgstation

import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import io.github.stuayu.epgstation.gateway.Gateway

@CapacitorPlugin(name = "EpgsBackgroundAudio")
class BackgroundAudioPlugin : Plugin() {
    override fun load() {
        BackgroundAudio.plugin = this
    }

    override fun handleOnDestroy() {
        if (BackgroundAudio.plugin === this) BackgroundAudio.plugin = null
    }

    fun emit(name: String, data: JSObject = JSObject()) {
        notifyListeners(name, data)
    }

    @PluginMethod
    fun setPlaybackContext(call: PluginCall) {
        val kind = call.getString("kind")
        val path = call.getString("audioPath")
        if (
            kind !in listOf("live", "recorded") ||
                path == null ||
                !path.startsWith("/api/streams/") ||
                !path.substringBefore('?').endsWith("/aac")
        ) {
            call.reject("Invalid playback context")
            return
        }
        BackgroundAudio.context =
            AudioContext(
                kind!!,
                path,
                call.getDouble("positionSec") ?: 0.0,
                call.getString("title") ?: "",
                call.getString("subtitle") ?: "",
            )
        getActivity()?.let { PipController.refresh(it) }
        call.resolve()
    }

    @PluginMethod
    fun updatePosition(call: PluginCall) {
        call.getDouble("positionSec")?.let {
            BackgroundAudio.context?.position = it.coerceAtLeast(0.0)
        }
        call.resolve()
    }

    @PluginMethod
    fun setPlaybackPaused(call: PluginCall) {
        val paused = call.getBoolean("paused")
        if (paused == null) {
            call.reject("Invalid playback paused state")
            return
        }
        BackgroundAudio.webPlayerPaused = paused
        call.resolve()
    }

    @PluginMethod
    fun clearPlaybackContext(call: PluginCall) {
        BackgroundAudio.context = null
        BackgroundAudio.webPlayerPaused = false
        getActivity()?.let { PipController.refresh(it) }
        call.resolve()
    }

    @PluginMethod
    fun setOptions(call: PluginCall) {
        val enabled = call.getBoolean("enabled") ?: true
        // 0 は原音 (bitrate を付けず、サーバが再エンコードしない)
        val bitrate = call.getInt("bitrate") ?: 0
        if (bitrate !in listOf(0, 64, 96, 128, 192)) {
            call.reject("Invalid bitrate")
            return
        }
        val pipPreferred = call.getBoolean("pipPreferred") ?: PipController.isPipPreferred(context)
        context
            .getSharedPreferences("background_audio", Context.MODE_PRIVATE)
            .edit()
            .putBoolean("enabled", enabled)
            .putInt("bitrate", bitrate)
            .apply()
        PipController.savePipPreferred(context, pipPreferred)
        getActivity()?.let { PipController.refresh(it) }
        call.resolve()
    }

    @PluginMethod
    fun getStats(call: PluginCall) {
        val (video, audio, other) = BackgroundAudio.gateway?.streamStats() ?: Triple(0L, 0L, 0L)
        call.resolve(
            JSObject()
                .put("videoBytes", video)
                .put("audioBytes", audio)
                .put("otherBytes", other)
                .put("audioOnly", BackgroundAudio.audioOnly)
        )
    }
}

data class AudioContext(
    val kind: String,
    val path: String,
    var position: Double,
    val title: String,
    val subtitle: String,
)

object BackgroundAudio {
    var plugin: BackgroundAudioPlugin? = null
    var context: AudioContext? = null
    var gateway: Gateway? = null
    var audioOnly = false
    @Volatile var webPlayerPaused = false
    var service: BackgroundAudioService? = null
    private var pending = false
    private var generation = 0
    private val handler = Handler(Looper.getMainLooper())
    private var startPosition = 0.0
    private var recorded = false

    fun background(activity: MainActivity, gw: Gateway) {
        gateway = gw
        val ctx = context ?: return
        val prefs = activity.getSharedPreferences("background_audio", Context.MODE_PRIVATE)
        if (!prefs.getBoolean("enabled", true)) return
        generation++
        val ticket = generation
        AppLog.i("audio", "background: start audio-only kind=${ctx.kind}")
        pending = true
        startPosition = ctx.position
        recorded = ctx.kind == "recorded"
        val bitrate = prefs.getInt("bitrate", 0)
        val url = buildAudioUrl(gw.port, ctx.path, bitrate, if (recorded) ctx.position else null)
        val intent =
            Intent(activity, BackgroundAudioService::class.java)
                .putExtra("url", url)
                .putExtra("secret", gw.secret)
                .putExtra("title", ctx.title)
                .putExtra("subtitle", ctx.subtitle)
        try {
            ContextCompat.startForegroundService(activity, intent)
        } catch (_: Exception) {
            pending = false
            return
        }
        handler.postDelayed(
            {
                if (pending && generation == ticket) {
                    pending = false
                    activity.stopService(intent)
                }
            },
            10000,
        )
    }

    fun ready() {
        if (!pending) return
        AppLog.i("audio", "audio-only started")
        pending = false
        audioOnly = true
        gateway?.disconnectVideoStreams()
        plugin?.emit("audioOnlyStarted")
    }

    /**
     * 音声の再生に失敗した。切り替え済み (映像を止めた後) なら状態を残し、前面で映像を戻せるようにする。
     *
     * @param positionSec 失敗までに再生した秒数
     */
    fun failed(positionSec: Double) {
        AppLog.w("audio", "audio-only failed")
        pending = false
        if (audioOnly) startPosition += positionSec
    }

    fun foreground(activity: MainActivity) {
        if (audioOnly) AppLog.i("audio", "foreground: resume video")
        generation++
        val resume = audioOnly
        val position = startPosition + (service?.positionSeconds() ?: 0.0)
        // 背景音声を停止していたら、映像も停止したまま戻す
        val paused = service?.isPaused() ?: false
        pending = false
        audioOnly = false
        activity.stopService(Intent(activity, BackgroundAudioService::class.java))
        if (resume) {
            val data = JSObject().put("paused", paused)
            if (recorded) data.put("positionSec", position)
            plugin?.emit("resumeVideo", data)
        }
    }

    fun release(activity: MainActivity) {
        generation++
        pending = false
        audioOnly = false
        webPlayerPaused = false
        context = null
        gateway = null
        activity.stopService(Intent(activity, BackgroundAudioService::class.java))
    }
}

/**
 * ゲートウェイ経由の音声 URL を組み立てる。
 *
 * bitrate は設定値で上書きし、録画は ss (秒) を付ける。
 *
 * bitrate が 0 (原音) のときは bitrate を付けず、サーバの再エンコードを避ける。
 */
fun buildAudioUrl(port: Int, path: String, bitrate: Int, startSec: Double?): String {
    val base = path.substringBefore('?')
    val params =
        path
            .substringAfter('?', "")
            .split('&')
            .filter { it.isNotEmpty() && !it.startsWith("bitrate=") && !it.startsWith("ss=") }
            .toMutableList()
    if (bitrate > 0) params.add("bitrate=$bitrate")
    if (startSec != null) params.add("ss=${startSec.coerceAtLeast(0.0).toLong()}")
    return "http://127.0.0.1:$port$base?${params.joinToString("&")}"
}
