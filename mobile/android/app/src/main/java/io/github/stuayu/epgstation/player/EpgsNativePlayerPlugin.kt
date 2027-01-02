package io.github.stuayu.epgstation.player

import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.Drawable
import android.webkit.WebView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import io.github.stuayu.epgstation.PipController

/**
 * ネイティブの映像プレイヤー (Media3 ExoPlayer) を WebView から操作する Capacitor プラグイン。 映像は WebView の背面の SurfaceView
 * で描き、映像データは JS へ渡さない。 状態は `state` / `clock` / `error` イベントで返す。
 */
@CapacitorPlugin(name = "EpgsNativePlayer")
class EpgsNativePlayerPlugin : Plugin() {
    private var gatewayPort: Int? = null
    private var gatewaySecret: String? = null
    private var attachedWebView: WebView? = null
    private var surface: NativePlayerSurface? = null
    private var engine: NativePlayerEngine? = null
    /** HLS 配信の停止タイマーを、JS が止まっていても更新し続ける (PiP・背景で映像と音声が切れないように) */
    private var keeper: StreamKeeper? = null

    /**
     * ゲートウェイの待ち受けポートと secret を渡す。MainActivity から呼ぶ。
     *
     * @param port ゲートウェイの待ち受けポート
     * @param secret ゲートウェイの secret (ヘッダーにだけ載せる)
     */
    fun attachGateway(port: Int, secret: String) {
        gatewayPort = port
        gatewaySecret = secret
    }

    /**
     * 映像の描画先を WebView の背面へ置く。WebView は透過になる。 読み込み時にも同じ WebView へ付け直すため、release 後の load でも再度置かれる。
     *
     * @param webView 上に重ねる WebView
     */
    fun attachToWebView(webView: WebView) {
        attachedWebView = webView
        ensureSurface().attach(webView)
    }

    /**
     * ゲートウェイ経由の映像を読み込む。既存のプレイヤーは破棄する。
     *
     * @param call `path` (ゲートウェイ相対), `positionSec?`, `autoplay?` (既定 false)
     */
    @PluginMethod
    fun load(call: PluginCall) {
        val path = call.getString("path")
        val port = gatewayPort
        val secret = gatewaySecret
        if (path == null || port == null || secret == null) {
            call.reject("Gateway is not attached or path is missing")
            return
        }
        val url = buildGatewayPlaybackUrl(port, path)
        if (url == null) {
            call.reject("Invalid path")
            return
        }
        val startSec = call.getDouble("positionSec") ?: 0.0
        val autoplay = call.getBoolean("autoplay") ?: false
        runOnMain(call) {
            val s = ensureSurface()
            // WebView の透過は実際に再生するときだけ行う (起動時から透過にすると Web 版の描画に影響しうるため)
            if (attachedWebView == null) attachedWebView = bridge.webView
            attachedWebView?.let { s.attach(it) }
            val e =
                engine
                    ?: NativePlayerEngine(
                            context,
                            s.view,
                            onVideoAspect = { s.setVideoAspect(it) },
                        ) { name, data ->
                            notifyListeners(name, data)
                        }
                        .also { engine = it }
            e.load(url, secret, startSec, autoplay)
            keeper?.stop()
            keeper =
                HlsStreamPath.streamId(path)?.let { id ->
                    StreamKeeper(port, secret, id).also { it.start() }
                }
            call.resolve()
        }
    }

    /**
     * 映像を載せる矩形を CSS ピクセルで指定する。width=0 で非表示。
     *
     * @param call `x`, `y`, `width`, `height` (CSS ピクセル、WebView 基準)
     */
    @PluginMethod
    fun setRect(call: PluginCall) {
        val x = call.getDouble("x")
        val y = call.getDouble("y")
        val width = call.getDouble("width")
        val height = call.getDouble("height")
        if (x == null || y == null || width == null || height == null) {
            call.reject("Invalid rect")
            return
        }
        runOnMain(call) {
            ensureSurface().setCssRect(x, y, width, height)
            call.resolve()
        }
    }

    /** 再生を始める。 */
    @PluginMethod
    fun play(call: PluginCall) {
        runOnMain(call) {
            engine?.play()
            call.resolve()
        }
    }

    /** 一時停止する。 */
    @PluginMethod
    fun pause(call: PluginCall) {
        runOnMain(call) {
            engine?.pause()
            call.resolve()
        }
    }

    /**
     * 指定位置へシークする。
     *
     * @param call `positionSec` (秒)
     */
    @PluginMethod
    fun seek(call: PluginCall) {
        val sec = call.getDouble("positionSec")
        if (sec == null || !sec.isFinite()) {
            call.reject("Invalid positionSec")
            return
        }
        runOnMain(call) {
            engine?.seek(sec)
            call.resolve()
        }
    }

    /**
     * 再生速度を変える。
     *
     * @param call `rate` (0 より大きく 4 以下)
     */
    @PluginMethod
    fun setRate(call: PluginCall) {
        val rate = call.getDouble("rate")
        if (rate == null || !PlayerClockMath.isValidRate(rate)) {
            call.reject("Invalid rate")
            return
        }
        runOnMain(call) {
            engine?.setRate(rate.toFloat())
            call.resolve()
        }
    }

    /** プレイヤーの音量を変更する。端末全体の音量は変えない。 */
    @PluginMethod
    fun setVolume(call: PluginCall) {
        val volume = call.getDouble("volume")
        if (volume == null || volume !in 0.0..1.0) {
            call.reject("Invalid volume")
            return
        }
        runOnMain(call) {
            engine?.setVolume(volume.toFloat())
            call.resolve()
        }
    }

    /**
     * 音声トラックを選ぶ。
     *
     * @param call `index` (映像入力内の音声トラックの位置、0 始まり)
     */
    @PluginMethod
    fun selectAudioTrack(call: PluginCall) {
        val index = call.getInt("index")
        if (index == null || index < 0) {
            call.reject("Invalid index")
            return
        }
        runOnMain(call) {
            val e = engine
            if (e == null || !e.selectAudioTrack(index)) {
                call.reject("Audio track not found")
            } else {
                call.resolve()
            }
        }
    }

    /** 現在のメディアと端末が提供する操作を返す。 */
    @PluginMethod
    fun getControls(call: PluginCall) {
        runOnMain(call) {
            call.resolve(
                JSObject()
                    .put("audioTracks", engine?.audioTrackCount() ?: 0)
                    .put("pip", PipController.isSupported(activity))
            )
        }
    }

    /** ライブの既定位置へ移る。 */
    @PluginMethod
    fun syncLive(call: PluginCall) {
        runOnMain(call) {
            engine?.syncLive()
            call.resolve()
        }
    }

    /** 操作バーから PiP へ移る。 */
    @PluginMethod
    fun enterPip(call: PluginCall) {
        runOnMain(call) {
            if (PipController.enterManually(activity)) call.resolve()
            else call.reject("PiP is not available")
        }
    }

    /** 現在の再生時計 `{ positionSec, playing, buffering, durationSec }` を返す。 */
    @PluginMethod
    fun getClock(call: PluginCall) {
        runOnMain(call) { call.resolve(engine?.clock() ?: NativePlayerEngine.emptyClock()) }
    }

    /**
     * 現在の映像フレームを静止画の data URL で返す。再生は止めない。
     *
     * @param call `format?` (`jpeg` 既定 / `png`), `quality?` (0〜1、既定 0.9、JPEG のみ), `maxWidth?` (1
     *   以上。元より大きい値は縮小しない)
     */
    @PluginMethod
    fun captureFrame(call: PluginCall) {
        val options =
            FrameCaptureOptions.create(
                format = call.getString("format"),
                quality = call.getDouble("quality"),
                maxWidth = call.getInt("maxWidth"),
            )
        // 型が違う値を既定値へ黙って戻すと、利用者の指定が効いていないまま撮れてしまう
        val typeMismatch =
            (call.hasNonNull("format") && call.getString("format") == null) ||
                (call.hasNonNull("quality") && call.getDouble("quality") == null) ||
                (call.hasNonNull("maxWidth") && call.getInt("maxWidth") == null)
        if (options == null || typeMismatch) {
            call.reject("Invalid capture options")
            return
        }
        runOnMain(call) {
            val e = engine
            if (e == null) {
                call.reject("Player is not loaded")
            } else {
                e.captureFrame(
                    options,
                    { result -> call.resolve(result) },
                    { reason -> call.reject(reason) },
                )
            }
        }
    }

    /** 映像・音声・デコーダの統計を返す。取れない値は null。 */
    @PluginMethod
    fun getStats(call: PluginCall) {
        runOnMain(call) { call.resolve(engine?.stats() ?: NativePlayerEngine.idleStats()) }
    }

    /**
     * 全画面表示の出入り。入るときは横向きへ回し、システムバーを隠す (端から内側へのスワイプで一時表示)。出るときは向きの固定を外してバーを戻す。
     *
     * @param call `enabled` (true で全画面)
     */
    @PluginMethod
    fun setFullscreen(call: PluginCall) {
        val enabled = call.getBoolean("enabled")
        if (enabled == null) {
            call.reject("enabled is required")
            return
        }
        runOnMain(call) {
            applyFullscreen(enabled)
            call.resolve()
        }
    }

    /** 全画面の状態を端末へ反映する。Activity が無いときは何もしない。 */
    private fun applyFullscreen(enabled: Boolean) {
        val act = activity ?: return
        val window = act.window
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        if (enabled) {
            act.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            controller.systemBarsBehavior =
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
            paintInsetsBackground(black = true)
        } else {
            paintInsetsBackground(black = false)
            act.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            controller.show(WindowInsetsCompat.Type.systemBars())
        }
    }

    /** 全画面へ入る前のウィンドウの背景。null なら退避していない。 */
    private var savedInsetsBackground: SavedBackground? = null

    private class SavedBackground(val drawable: Drawable?)

    /** カメラの切り欠き分の余白 (ウィンドウの内容がその内側へ寄る) を、全画面の間だけ黒にする。 */
    private fun paintInsetsBackground(black: Boolean) {
        val window = activity?.window ?: return
        if (black) {
            if (savedInsetsBackground == null)
                savedInsetsBackground = SavedBackground(window.decorView.background)
            // setBackgroundColor は今の ColorDrawable の色を書き換えるため、退避した背景まで黒になる。別の物へ差し替える
            window.decorView.background = ColorDrawable(Color.BLACK)
        } else {
            savedInsetsBackground?.let { window.decorView.background = it.drawable }
            savedInsetsBackground = null
        }
    }

    /**
     * Capacitor の SystemBars は画面の回転などのたびにウィンドウの背景をテーマの色へ戻すため、全画面の間は塗り直す。 同じ通知を受ける SystemBars
     * の処理より後になるように post する。
     */
    override fun handleOnConfigurationChanged(newConfig: Configuration) {
        super.handleOnConfigurationChanged(newConfig)
        bridge?.webView?.post {
            if (savedInsetsBackground != null) paintInsetsBackground(black = true)
        }
    }

    /** プレイヤーを解放し、映像の描画先を WebView から外す。`keepPresentation` が true (読み直し) のときは全画面と描画先を保つ。 */
    @PluginMethod
    fun release(call: PluginCall) {
        val keepPresentation = call.getBoolean("keepPresentation") ?: false
        runOnMain(call) {
            releaseAll(keepPresentation)
            call.resolve()
        }
    }

    override fun handleOnDestroy() {
        releaseAll()
        attachedWebView = null
        super.handleOnDestroy()
    }

    /**
     * 配信の保持 (keep) を止める。背景音声 (音声専用再生) へ切り替えるとき、見えない映像の配信を保持し続けないために呼ぶ。 映像を再開するとき (JS が読み込み直すとき)
     * は、`load` が新しい配信の保持を始める。
     */
    fun stopKeeper() {
        keeper?.stop()
        keeper = null
    }

    /** 映像プレイヤーを利用者が停止しているか (背景音声を始めない判定)。main スレッドから呼ぶ。 */
    fun isPlaybackPaused(): Boolean = engine?.isPausedByRequest() ?: false

    private fun releaseAll(keepPresentation: Boolean = false) {
        // 全画面のまま離れても、向きの固定とバーの非表示を残さない
        if (!keepPresentation) applyFullscreen(false)
        keeper?.stop()
        keeper = null
        engine?.release()
        engine = null
        if (!keepPresentation) surface?.detach()
    }

    private fun ensureSurface(): NativePlayerSurface {
        return surface ?: NativePlayerSurface(context).also { surface = it }
    }

    /** JSON に値が入っている (null ではない) かどうか。 */
    private fun PluginCall.hasNonNull(key: String): Boolean {
        return data.has(key) && !data.isNull(key)
    }

    /** ExoPlayer と SurfaceView は main スレッドでだけ扱う。例外は reject へ変換する。 */
    private fun runOnMain(call: PluginCall, block: () -> Unit) {
        val act = activity
        if (act == null) {
            call.reject("Activity is not available")
            return
        }
        act.runOnUiThread {
            try {
                block()
            } catch (e: Exception) {
                call.reject("NativePlayer failed: ${e.javaClass.simpleName}")
            }
        }
    }
}
