package io.github.stuayu.epgstation.player

import io.github.stuayu.epgstation.AppLog
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/**
 * 再生中の HLS 配信へ、停止タイマーの更新 (keep) を一定間隔で送り続ける。
 *
 * サーバーは 15 秒間 keep が来ないと配信を止める。keep は JS (WebView) からも送るが、アプリが背景・PiP に回ると WebView の JS が止まるため、PiP
 * の映像や音声が約 15 秒で切れる。ネイティブ側でも送り、JS が止まっても配信を保つ。
 */
object HlsStreamPath {
    private const val PREFIX = "/streamfiles/stream"
    private const val SUFFIX = ".m3u8"

    /**
     * HLS のプレイリストのパス (`/streamfiles/stream<streamId>.m3u8`、クエリは無視) から streamId を取り出す。 変種プレイリスト
     * (`stream<N>v.m3u8` など) や別のパスは null。
     *
     * @param path ゲートウェイ相対パス
     * @return streamId。該当しなければ null
     */
    fun streamId(path: String): Int? {
        val pathOnly = path.substringBefore('?')
        if (!pathOnly.startsWith(PREFIX) || !pathOnly.endsWith(SUFFIX)) return null
        if (pathOnly.length < PREFIX.length + SUFFIX.length) return null
        val digits = pathOnly.substring(PREFIX.length, pathOnly.length - SUFFIX.length)
        if (digits.isEmpty() || !digits.all { it in '0'..'9' }) return null
        return digits.toIntOrNull()
    }
}

/**
 * keep を送るタイマー。送信は専用のスレッドで行い、main スレッドを塞がない。
 *
 * @param port ゲートウェイの待ち受けポート
 * @param secret ゲートウェイの secret (ヘッダーにだけ載せる)
 * @param streamId 配信 ID
 */
class StreamKeeper(private val port: Int, private val secret: String, private val streamId: Int) {
    private val schedule = StreamKeepSchedule(INTERVAL_SEC, TimeUnit.SECONDS) { send() }

    fun start() = schedule.start()

    fun stop() = schedule.stop()

    private fun send() {
        try {
            val connection =
                URL("http://127.0.0.1:$port/api/streams/$streamId/keep").openConnection()
                    as HttpURLConnection
            try {
                connection.requestMethod = "PUT"
                connection.setRequestProperty(NativePlayerEngine.GATEWAY_SECRET_HEADER, secret)
                connection.connectTimeout = TIMEOUT_MS
                connection.readTimeout = TIMEOUT_MS
                // 応答は使わない。失敗しても次の周期で再送する
                val code = connection.responseCode
                if (code != 200) AppLog.w("keeper", "keep stream=$streamId status=$code")
            } finally {
                connection.disconnect()
            }
        } catch (e: Exception) {
            // 通信の失敗は次の周期で再送する
            AppLog.w("keeper", "keep stream=$streamId failed: ${e.javaClass.simpleName}")
        }
    }

    companion object {
        /** keep の送信間隔 (秒)。サーバーの停止タイマー (15 秒) より十分短くする。 */
        const val INTERVAL_SEC = 5L
        private const val TIMEOUT_MS = 3000
    }
}

/** One timer per stream; repeated starts are idempotent and stop is terminal. */
internal class StreamKeepSchedule(
    private val delay: Long,
    private val unit: TimeUnit,
    private val send: () -> Unit,
) {
    private val executor = Executors.newSingleThreadScheduledExecutor()
    private var task: ScheduledFuture<*>? = null

    @Synchronized
    fun start() {
        if (executor.isShutdown || task != null) return
        task = executor.scheduleWithFixedDelay(send, 0, delay, unit)
    }

    @Synchronized
    fun stop() {
        task?.cancel(false)
        task = null
        executor.shutdown()
    }
}
