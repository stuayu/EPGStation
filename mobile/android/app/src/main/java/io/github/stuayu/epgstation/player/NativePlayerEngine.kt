package io.github.stuayu.epgstation.player

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Base64
import android.view.SurfaceView
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.Metadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.common.TrackGroup
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.DecoderCounters
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.extractor.DefaultExtractorsFactory
import androidx.media3.extractor.ts.DefaultTsPayloadReaderFactory
import com.getcapacitor.JSObject
import io.github.stuayu.epgstation.AppLog
import org.json.JSONObject

/**
 * ExoPlayer の生成・操作・イベントの JS 向け変換を担う。 すべて main スレッドから呼ぶ。release で ExoPlayer を確実に解放する。
 *
 * @param context ExoPlayer を作るためのコンテキスト (applicationContext を使う)
 * @param surfaceView 映像の描画先
 * @param onVideoAspect 映像の縦横比 (幅 / 高さ) が分かったときの通知。SurfaceView の矩形へ収めるのに使う
 * @param emit JS へ送るイベント名とデータ (`state` / `clock` / `error`)
 */
@OptIn(markerClass = [UnstableApi::class])
class NativePlayerEngine(
    context: Context,
    private val surfaceView: SurfaceView,
    private val onVideoAspect: (Double) -> Unit = {},
    private val emit: (String, JSObject) -> Unit,
) {
    private val appContext = context.applicationContext
    private val handler = Handler(Looper.getMainLooper())
    private val clockThrottle = ClockThrottle()
    private val frameCapturer = FrameCapturer()
    private var player: ExoPlayer? = null
    private var lastState: String? = null
    private var hasError = false
    private var decoderName: String? = null
    private var decoderCounters: DecoderCounters? = null
    private var droppedFrames = 0L
    private var videoTrackUnsupported = false
    private var noDecoderReported = false

    /** 時計の確認周期。通知自体は [ClockThrottle] で 1 秒ごとに絞る。 */
    private val tick =
        object : Runnable {
            override fun run() {
                if (player == null) return
                if (clockThrottle.shouldEmit(SystemClock.elapsedRealtime())) {
                    emit("clock", clock())
                }
                handler.postDelayed(this, TICK_INTERVAL_MS)
            }
        }

    private val playerListener =
        object : Player.Listener {
            override fun onPlaybackStateChanged(playbackState: Int) {
                emitStateIfChanged()
            }

            override fun onPlayerError(error: PlaybackException) {
                AppLog.e(
                    "player",
                    "error ${error.errorCodeName}(${error.errorCode}): ${error.message}",
                )
                hasError = true
                emitStateIfChanged()
                emit(
                    "error",
                    JSObject()
                        .put("code", PlaybackStateMapper.mapErrorCode(error.errorCode))
                        .put("message", error.errorCodeName),
                )
            }

            override fun onMetadata(metadata: Metadata) {
                // HLS (fMP4) の emsg に入った ARIB 字幕 (ID3 PRIV) を JS へ渡す。JS 側が aribb24.js で描く
                val timeSec = metadataPositionSec(metadata.presentationTimeUs)
                for (i in 0 until metadata.length()) {
                    val payload = TimedMetadataPayload.fromEntry(metadata.get(i)) ?: continue
                    emit(
                        "timedMetadata",
                        JSObject()
                            .put("time", timeSec)
                            .put("data", Base64.encodeToString(payload, Base64.NO_WRAP)),
                    )
                }
            }

            override fun onTracksChanged(tracks: Tracks) {
                val videoTracks = VideoTrackSupport.fromTracks(tracks)
                videoTrackUnsupported = VideoTrackSupport.isVideoUnplayable(videoTracks)
                if (!videoTrackUnsupported || noDecoderReported) return
                // 映像が再生できないまま音声だけ進む状態を error で知らせる。再生は止めない (音声継続の判断は JS 側)。
                noDecoderReported = true
                val mime = VideoTrackSupport.describeMime(videoTracks) ?: "映像"
                emit(
                    "error",
                    JSObject().put("code", "NO_DECODER").put("message", "$mime を再生できるデコーダがありません"),
                )
            }
        }

    private val analyticsListener =
        object : AnalyticsListener {
            override fun onVideoDecoderInitialized(
                eventTime: AnalyticsListener.EventTime,
                name: String,
                initializedTimestampMs: Long,
                initializationDurationMs: Long,
            ) {
                decoderName = name
                AppLog.i("player", "decoder initialized $name in ${initializationDurationMs}ms")
            }

            override fun onVideoSizeChanged(
                eventTime: AnalyticsListener.EventTime,
                videoSize: androidx.media3.common.VideoSize,
            ) {
                AppLog.i(
                    "player",
                    "videoSize=${videoSize.width}x${videoSize.height} par=${videoSize.pixelWidthHeightRatio}",
                )
                if (videoSize.width > 0 && videoSize.height > 0) {
                    onVideoAspect(
                        videoSize.width * videoSize.pixelWidthHeightRatio.toDouble() /
                            videoSize.height
                    )
                }
            }

            override fun onRenderedFirstFrame(
                eventTime: AnalyticsListener.EventTime,
                output: Any,
                renderTimeMs: Long,
            ) {
                AppLog.i("player", "first frame rendered")
            }

            override fun onLoadError(
                eventTime: AnalyticsListener.EventTime,
                loadEventInfo: androidx.media3.exoplayer.source.LoadEventInfo,
                mediaLoadData: androidx.media3.exoplayer.source.MediaLoadData,
                error: java.io.IOException,
                wasCanceled: Boolean,
            ) {
                // URL のクエリは出さない (認証値が入りうる)
                val path = loadEventInfo.uri.encodedPath ?: "-"
                AppLog.w(
                    "player",
                    "load error ${error.javaClass.simpleName} canceled=$wasCanceled path=$path " +
                        "bytes=${loadEventInfo.bytesLoaded} elapsed=${loadEventInfo.loadDurationMs}ms",
                )
            }

            override fun onAudioUnderrun(
                eventTime: AnalyticsListener.EventTime,
                bufferSize: Int,
                bufferSizeMs: Long,
                elapsedSinceLastFeedMs: Long,
            ) {
                AppLog.w(
                    "player",
                    "audio underrun bufferMs=$bufferSizeMs sinceFeed=${elapsedSinceLastFeedMs}ms",
                )
            }

            override fun onBandwidthEstimate(
                eventTime: AnalyticsListener.EventTime,
                totalLoadTimeMs: Int,
                totalBytesLoaded: Long,
                bitrateEstimate: Long,
            ) {
                AppLog.d("player", "bandwidth estimate=${bitrateEstimate / 1000}kbps")
            }

            override fun onPlayWhenReadyChanged(
                eventTime: AnalyticsListener.EventTime,
                playWhenReady: Boolean,
                reason: Int,
            ) {
                // reason: 3 = 音声フォーカスの喪失、5 = 出力デバイスの切断
                AppLog.i("player", "playWhenReady=$playWhenReady reason=$reason")
            }

            override fun onPlaybackSuppressionReasonChanged(
                eventTime: AnalyticsListener.EventTime,
                playbackSuppressionReason: Int,
            ) {
                AppLog.i("player", "playbackSuppressionReason=$playbackSuppressionReason")
            }

            override fun onVideoEnabled(
                eventTime: AnalyticsListener.EventTime,
                counters: DecoderCounters,
            ) {
                decoderCounters = counters
            }

            override fun onDroppedVideoFrames(
                eventTime: AnalyticsListener.EventTime,
                count: Int,
                elapsedMs: Long,
            ) {
                droppedFrames += count
                AppLog.w("player", "dropped $count frames in ${elapsedMs}ms (total $droppedFrames)")
            }
        }

    /**
     * ゲートウェイ経由の URL を読み込んで準備する。既存のプレイヤーは破棄する。
     *
     * @param url 再生 URL (127.0.0.1 のゲートウェイ)
     * @param gatewaySecret ゲートウェイの secret。ヘッダーにだけ載せ、ログへ出さない
     * @param startSec 開始位置 (秒)
     * @param autoplay 準備できたら再生を始めるか
     */
    fun load(url: String, gatewaySecret: String, startSec: Double, autoplay: Boolean) {
        AppLog.i(
            "player",
            "load path=${url.substringAfter("127.0.0.1").substringAfter('/')} start=$startSec autoplay=$autoplay",
        )
        releasePlayer()
        val http =
            DefaultHttpDataSource.Factory()
                .setDefaultRequestProperties(mapOf(GATEWAY_SECRET_HEADER to gatewaySecret))
        val extractors =
            DefaultExtractorsFactory()
                .setTsExtractorFlags(DefaultTsPayloadReaderFactory.FLAG_ALLOW_NON_IDR_KEYFRAMES)
        val p =
            ExoPlayer.Builder(appContext)
                .setMediaSourceFactory(DefaultMediaSourceFactory(http, extractors))
                .build()
        p.setAudioAttributes(
            AudioAttributes.Builder()
                .setUsage(C.USAGE_MEDIA)
                .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
                .build(),
            true,
        )
        p.addListener(playerListener)
        p.addAnalyticsListener(analyticsListener)
        p.setVideoSurfaceView(surfaceView)
        p.setMediaItem(MediaItem.fromUri(url), PlayerClockMath.secToMs(startSec))
        p.playWhenReady = autoplay
        p.prepare()
        player = p
        clockThrottle.reset()
        handler.post(tick)
    }

    /** 再生を始める。 */
    fun play() {
        hasError = false
        player?.play()
    }

    /** 一時停止する。 */
    fun pause() {
        player?.pause()
    }

    /** 利用者が停止した、または終端に達しているか。 */
    fun isPausedByRequest(): Boolean {
        val p = player ?: return false
        return !p.playWhenReady || p.playbackState == Player.STATE_ENDED
    }

    /**
     * 指定位置へシークする。
     *
     * @param positionSec 位置 (秒)
     */
    fun seek(positionSec: Double) {
        val p = player ?: return
        p.seekTo(
            (PlayerClockMath.secToMs(positionSec) - windowOffsetUs(p) / 1000L).coerceAtLeast(0L)
        )
    }

    /**
     * 再生速度を変える。
     *
     * @param rate 再生速度 (呼び出し側で [PlayerClockMath.isValidRate] を確認済み)
     */
    fun setRate(rate: Float) {
        player?.setPlaybackParameters(PlaybackParameters(rate))
    }

    /** プレイヤーの音量を設定する。 */
    fun setVolume(volume: Float) {
        player?.volume = volume
    }

    /**
     * 音声トラックを選ぶ。index は映像入力内のすべての音声トラックを先頭から数えた位置。
     *
     * @param index 音声トラックの位置
     * @return 選べたとき true。読み込み前や範囲外は false
     */
    fun selectAudioTrack(index: Int): Boolean {
        val p = player ?: return false
        val (group, trackIndex) = findAudioTrack(p.currentTracks, index) ?: return false
        p.trackSelectionParameters =
            p.trackSelectionParameters
                .buildUpon()
                .setOverrideForType(TrackSelectionOverride(group, trackIndex))
                .build()
        return true
    }

    /** Media3 が決めたライブの既定位置へ移る。 */
    fun syncLive() {
        player?.takeIf { it.isCurrentMediaItemLive }?.seekToDefaultPosition()
    }

    /** selectAudioTrack と同じ順序で数えた音声トラック数。 */
    fun audioTrackCount(): Int =
        player?.currentTracks?.groups?.filter { it.type == C.TRACK_TYPE_AUDIO }?.sumOf { it.length }
            ?: 0

    /** 現在の再生時計を返す。 */
    /**
     * metadata の表示時刻 (メディア時間、マイクロ秒) を、時計 ([clock] の positionSec) と同じ基準の秒へ直す。 時刻が不明なときは現在の再生位置を使う。
     */
    private fun metadataPositionSec(presentationTimeUs: Long): Double {
        val p = player ?: return 0.0
        if (presentationTimeUs == C.TIME_UNSET) return PlayerClockMath.toSeconds(positionMs(p))

        return presentationTimeUs / 1_000_000.0
    }

    /** 変換中の録画 HLS は古いセグメントが消えて窓の先頭が進むため、消えた分を足した位置を使う */
    private fun windowOffsetUs(p: Player): Long {
        val timeline = p.currentTimeline
        if (timeline.isEmpty) return 0L

        return timeline
            .getWindow(p.currentMediaItemIndex, Timeline.Window())
            .positionInFirstPeriodUs
    }

    private fun positionMs(p: Player): Long =
        PlayerClockMath.periodPositionMs(p.currentPosition, windowOffsetUs(p))

    fun clock(): JSObject {
        val p = player ?: return emptyClock()
        return JSObject()
            .put("positionSec", PlayerClockMath.toSeconds(positionMs(p)))
            .put("playing", p.isPlaying)
            .put("buffering", p.playbackState == Player.STATE_BUFFERING)
            .put("durationSec", orNull(PlayerClockMath.durationSec(p.duration)))
    }

    /**
     * 現在の映像フレームを静止画として取り出す。 寸法は ExoPlayer の videoSize を使い、再生は止めない。 結果と失敗は main スレッドで返る。
     *
     * @param options 形式・品質・縮小幅 (検証済み)
     * @param onSuccess `{ dataUrl, width, height, positionSec, scaled }` を受け取る
     * @param onError 失敗理由を受け取る
     */
    fun captureFrame(
        options: FrameCaptureOptions,
        onSuccess: (JSObject) -> Unit,
        onError: (String) -> Unit,
    ) {
        val p = player
        if (p == null) {
            onError("プレイヤーが読み込まれていません")
            return
        }
        val size = p.videoSize
        val (videoWidth, videoHeight) =
            FrameCaptureMath.orientedSize(size.width, size.height, size.unappliedRotationDegrees)
        frameCapturer.capture(
            surfaceView,
            options,
            videoWidth,
            videoHeight,
            PlayerClockMath.toSeconds(positionMs(p)),
            onSuccess,
            onError,
        )
    }

    /** 映像・音声・デコーダの統計を返す。取れない値は null。 */
    fun stats(): JSObject {
        val p = player
        val counters = decoderCounters
        counters?.ensureUpdated()
        return JSObject()
            .put("decoderName", orNull(decoderName))
            .put("videoFormat", orNull(p?.videoFormat?.let { videoFormatJson(it) }))
            .put("audioFormat", orNull(p?.audioFormat?.let { audioFormatJson(it) }))
            .put("droppedFrames", droppedFrames)
            .put("totalFrames", orNull(counters?.renderedOutputBufferCount?.toLong()))
            .put(
                "bufferedSec",
                p?.let { PlayerClockMath.bufferedSec(it.bufferedPosition, it.currentPosition) }
                    ?: 0.0,
            )
            .put("videoTrackUnsupported", videoTrackUnsupported)
    }

    /** プレイヤーを解放し、リスナーと描画先の関連付けを外す。 */
    fun release() {
        releasePlayer()
        frameCapturer.release()
    }

    private fun releasePlayer() {
        handler.removeCallbacks(tick)
        val p = player ?: return
        player = null
        p.removeListener(playerListener)
        p.removeAnalyticsListener(analyticsListener)
        p.clearVideoSurfaceView(surfaceView)
        p.release()
        lastState = null
        hasError = false
        decoderName = null
        decoderCounters = null
        droppedFrames = 0L
        videoTrackUnsupported = false
        noDecoderReported = false
    }

    /** 状態が前回から変わったときだけ `state` を通知する。 */
    private fun emitStateIfChanged() {
        val p = player ?: return
        val state = PlaybackStateMapper.mapState(p.playbackState, hasError)
        if (state == lastState) return
        lastState = state
        AppLog.i(
            "player",
            "state=$state pos=${p.currentPosition}ms buffered=${p.bufferedPosition}ms",
        )
        emit("state", JSObject().put("state", state))
    }

    companion object {
        private const val TICK_INTERVAL_MS = 250L
        internal const val GATEWAY_SECRET_HEADER = "X-EPGS-Gateway-Secret"

        /** プレイヤー未読み込み時の時計。 */
        fun emptyClock(): JSObject {
            return JSObject()
                .put("positionSec", 0.0)
                .put("playing", false)
                .put("buffering", false)
                .put("durationSec", JSONObject.NULL)
        }

        /** プレイヤー未読み込み時の統計。 */
        fun idleStats(): JSObject {
            return JSObject()
                .put("decoderName", JSONObject.NULL)
                .put("videoFormat", JSONObject.NULL)
                .put("audioFormat", JSONObject.NULL)
                .put("droppedFrames", 0L)
                .put("totalFrames", JSONObject.NULL)
                .put("bufferedSec", 0.0)
                .put("videoTrackUnsupported", false)
        }

        private fun orNull(value: Any?): Any = value ?: JSONObject.NULL

        private fun positiveOrNull(value: Int): Any = if (value > 0) value else JSONObject.NULL

        private fun videoFormatJson(format: Format): JSONObject {
            return JSONObject()
                .put("mime", orNull(format.sampleMimeType))
                .put("width", positiveOrNull(format.width))
                .put("height", positiveOrNull(format.height))
                .put(
                    "frameRate",
                    if (format.frameRate > 0f) format.frameRate.toDouble() else JSONObject.NULL,
                )
        }

        private fun audioFormatJson(format: Format): JSONObject {
            return JSONObject()
                .put("mime", orNull(format.sampleMimeType))
                .put("channelCount", positiveOrNull(format.channelCount))
                .put("sampleRate", positiveOrNull(format.sampleRate))
        }

        /** 音声トラックの全体位置から、所属するグループと group 内の位置を求める。 */
        private fun findAudioTrack(tracks: Tracks, index: Int): Pair<TrackGroup, Int>? {
            if (index < 0) return null
            var remaining = index
            for (group in tracks.groups) {
                if (group.type != C.TRACK_TYPE_AUDIO) continue
                val length = group.mediaTrackGroup.length
                if (remaining < length) return Pair(group.mediaTrackGroup, remaining)
                remaining -= length
            }
            return null
        }
    }
}
