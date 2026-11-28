package io.github.stuayu.epgstation.player

import android.graphics.Bitmap
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.util.Base64
import android.view.PixelCopy
import android.view.SurfaceView
import com.getcapacitor.JSObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.atomic.AtomicBoolean

/**
 * SurfaceView の内容を PixelCopy で静止画に取り出す。 PixelCopy の完了は専用スレッドで受け、縮小と圧縮もそのスレッドで行う。 結果・失敗は main
 * スレッドで返す。再生は止めない (映像の描画には触れない)。
 */
class FrameCapturer {
    private val mainHandler = Handler(Looper.getMainLooper())
    private var thread: HandlerThread? = null
    private var worker: Handler? = null

    /**
     * 現在の映像面を取り出す。 映像の元解像度で取れなければ、描画面の表示サイズで取り直し `scaled` を true にする。
     *
     * @param surfaceView 映像の描画先
     * @param options 形式・品質・縮小幅
     * @param videoWidth 映像の表示上の幅 (0 のときは未確定。表示サイズで取る)
     * @param videoHeight 映像の表示上の高さ
     * @param positionSec キャプチャ要求時点の再生位置 (秒)
     * @param onSuccess 成功時に `{ dataUrl, width, height, positionSec, scaled }` を受け取る (main スレッド)
     * @param onError 失敗理由を受け取る (main スレッド)
     */
    fun capture(
        surfaceView: SurfaceView,
        options: FrameCaptureOptions,
        videoWidth: Int,
        videoHeight: Int,
        positionSec: Double,
        onSuccess: (JSObject) -> Unit,
        onError: (String) -> Unit,
    ) {
        if (
            !surfaceView.holder.surface.isValid || surfaceView.width <= 0 || surfaceView.height <= 0
        ) {
            onError("映像面がまだ準備できていません")
            return
        }
        val job =
            CaptureJob(
                surfaceView = surfaceView,
                options = options,
                positionSec = positionSec,
                handler = workerHandler(),
                onSuccess = onSuccess,
                onError = onError,
            )
        mainHandler.postDelayed(job.watchdog, TIMEOUT_MS)
        if (videoWidth > 0 && videoHeight > 0) {
            job.copyAt(videoWidth, videoHeight, scaled = false, canRetry = true)
        } else {
            job.copyAt(surfaceView.width, surfaceView.height, scaled = true, canRetry = false)
        }
    }

    /** 専用スレッドを止める。待機中のキャプチャは時間切れで失敗する。 */
    fun release() {
        thread?.quitSafely()
        thread = null
        worker = null
    }

    private fun workerHandler(): Handler {
        worker?.let {
            return it
        }
        val t = HandlerThread(THREAD_NAME).apply { start() }
        thread = t
        return Handler(t.looper).also { worker = it }
    }

    /** 1 回のキャプチャの状態。 寸法を変えた再試行 (元解像度 → 表示サイズ) をまたいで完了を 1 度だけ返す。 */
    private inner class CaptureJob(
        private val surfaceView: SurfaceView,
        private val options: FrameCaptureOptions,
        private val positionSec: Double,
        private val handler: Handler,
        private val onSuccess: (JSObject) -> Unit,
        private val onError: (String) -> Unit,
    ) {
        private val finished = AtomicBoolean(false)

        /** 時間切れの監視。完了時に外す。 */
        val watchdog = Runnable { fail("フレームの取得がタイムアウトしました") }

        /**
         * 指定寸法の一時 Bitmap へ PixelCopy する。失敗時、canRetry なら表示サイズで 1 度だけ取り直す。
         *
         * @param width 取得する幅
         * @param height 取得する高さ
         * @param scaled 表示サイズへ落とした取得かどうか
         * @param canRetry 失敗時に表示サイズで取り直してよいか
         */
        fun copyAt(width: Int, height: Int, scaled: Boolean, canRetry: Boolean) {
            val bitmap =
                try {
                    Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
                } catch (e: OutOfMemoryError) {
                    null
                } catch (e: IllegalArgumentException) {
                    null
                }
            if (bitmap == null) {
                retryOrFail(canRetry, "一時画像を確保できませんでした")
                return
            }
            val listener =
                PixelCopy.OnPixelCopyFinishedListener { result ->
                    if (result == PixelCopy.SUCCESS) {
                        encodeAndFinish(bitmap, scaled)
                    } else {
                        bitmap.recycle()
                        retryOrFail(canRetry, reasonOf(result))
                    }
                }
            try {
                if (Build.VERSION.SDK_INT >= 26) {
                    PixelCopy.request(surfaceView, bitmap, listener, handler)
                } else {
                    PixelCopy.request(surfaceView.holder.surface, bitmap, listener, handler)
                }
            } catch (e: IllegalArgumentException) {
                bitmap.recycle()
                retryOrFail(canRetry, "PixelCopy を開始できませんでした")
            } catch (e: IllegalStateException) {
                bitmap.recycle()
                retryOrFail(canRetry, "映像面が無効になりました")
            }
        }

        /** PixelCopy の完了スレッドで縮小・圧縮し、結果を main へ返す。 */
        private fun encodeAndFinish(source: Bitmap, scaled: Boolean) {
            try {
                val size =
                    FrameCaptureMath.outputSize(source.width, source.height, options.maxWidth)
                if (size == null) {
                    source.recycle()
                    fail("画像サイズが不正です")
                    return
                }
                val output =
                    if (size.first == source.width && size.second == source.height) {
                        source
                    } else {
                        Bitmap.createScaledBitmap(source, size.first, size.second, true)
                    }
                val compressFormat =
                    if (options.format == FrameFormat.PNG) {
                        Bitmap.CompressFormat.PNG
                    } else {
                        Bitmap.CompressFormat.JPEG
                    }
                val bytes = ByteArrayOutputStream()
                val ok = output.compress(compressFormat, options.qualityPercent, bytes)
                val width = output.width
                val height = output.height
                if (output !== source) output.recycle()
                source.recycle()
                if (!ok) {
                    fail("画像の変換に失敗しました")
                    return
                }
                val encoded = Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP)
                val dataUrl = "data:${options.format.mimeType};base64,$encoded"
                succeed(
                    JSObject()
                        .put("dataUrl", dataUrl)
                        .put("width", width)
                        .put("height", height)
                        .put("positionSec", positionSec)
                        .put("scaled", scaled)
                )
            } catch (e: Exception) {
                source.recycle()
                fail("画像の変換中に例外が発生しました")
            }
        }

        private fun retryOrFail(canRetry: Boolean, reason: String) {
            if (canRetry) {
                // 元解像度で取れなかった端末は表示サイズで取り直す。main で呼んで PixelCopy の開始を一箇所にまとめる。
                mainHandler.post {
                    copyAt(surfaceView.width, surfaceView.height, scaled = true, canRetry = false)
                }
            } else {
                fail(reason)
            }
        }

        private fun succeed(result: JSObject) {
            if (!finished.compareAndSet(false, true)) return
            mainHandler.removeCallbacks(watchdog)
            mainHandler.post { onSuccess(result) }
        }

        private fun fail(reason: String) {
            if (!finished.compareAndSet(false, true)) return
            mainHandler.removeCallbacks(watchdog)
            mainHandler.post { onError(reason) }
        }
    }

    companion object {
        private const val THREAD_NAME = "epgs-frame-capture"
        private const val TIMEOUT_MS = 5000L

        /**
         * PixelCopy の結果コードを利用者向けの理由文へ変換する。
         *
         * @param result PixelCopy の結果コード
         * @return 理由文
         */
        fun reasonOf(result: Int): String {
            return when (result) {
                PixelCopy.ERROR_SOURCE_NO_DATA -> "映像がまだ描画されていません"
                PixelCopy.ERROR_SOURCE_INVALID -> "映像面が無効です"
                PixelCopy.ERROR_DESTINATION_INVALID -> "保存先の画像が無効です"
                PixelCopy.ERROR_TIMEOUT -> "PixelCopy がタイムアウトしました"
                else -> "PixelCopy が失敗しました (code=$result)"
            }
        }
    }
}
