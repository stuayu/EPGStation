package io.github.stuayu.epgstation

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.annotation.OptIn
import androidx.core.app.NotificationCompat
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService

@OptIn(markerClass = [UnstableApi::class])
class BackgroundAudioService : MediaSessionService() {
    private var player: ExoPlayer? = null
    private var session: MediaSession? = null
    private val handler = Handler(Looper.getMainLooper())
    private var retryRunnable: Runnable? = null
    private var retryAttempt = 0
    private var pausedAtMs: Long? = null
    private var isLive = false

    override fun onCreate() {
        super.onCreate()
        BackgroundAudio.service = this
        if (Build.VERSION.SDK_INT >= 26)
            getSystemService(NotificationManager::class.java)
                .createNotificationChannel(
                    NotificationChannel(
                        "background_audio",
                        "バックグラウンド音声",
                        NotificationManager.IMPORTANCE_LOW,
                    )
                )
        val launch =
            PendingIntent.getActivity(
                this,
                0,
                Intent(this, MainActivity::class.java),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
        startForeground(
            101,
            NotificationCompat.Builder(this, "background_audio")
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setContentTitle("音声を準備中")
                .setContentIntent(launch)
                .build(),
        )
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val url =
            intent?.getStringExtra("url") ?: return super.onStartCommand(intent, flags, startId)
        cancelRetry()
        retryAttempt = 0
        pausedAtMs = null
        isLive = isLiveAudioUrl(url)
        session?.release()
        player?.release()
        val http =
            DefaultHttpDataSource.Factory()
                .setDefaultRequestProperties(
                    mapOf("X-EPGS-Gateway-Secret" to (intent.getStringExtra("secret") ?: ""))
                )
        // 音声フォーカス (電話着信・他アプリ再生で一時停止/ダッキング、終われば再開) は Media3 の既定動作に任せる
        val attributes =
            AudioAttributes.Builder()
                .setUsage(C.USAGE_MEDIA)
                .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
                .build()
        val p =
            ExoPlayer.Builder(this)
                .setMediaSourceFactory(DefaultMediaSourceFactory(this).setDataSourceFactory(http))
                .setAudioAttributes(attributes, /* handleAudioFocus= */ true)
                // イヤホン・Bluetooth の切断で一時停止する (既定 ON だが明示する)
                .setHandleAudioBecomingNoisy(true)
                // 画面ロック中もネットワーク受信を維持する
                .setWakeMode(C.WAKE_MODE_NETWORK)
                .build()
        player = p
        session = MediaSession.Builder(this, p).build()
        p.addListener(
            object : Player.Listener {
                override fun onIsPlayingChanged(isPlaying: Boolean) {
                    AppLog.i("audio", "service isPlaying=$isPlaying")
                    if (isPlaying) BackgroundAudio.ready()
                }

                override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
                    AppLog.i("audio", "service playWhenReady=$playWhenReady reason=$reason")
                    if (!playWhenReady) {
                        pausedAtMs = SystemClock.elapsedRealtime()
                        return
                    }
                    val since = pausedAtMs ?: return
                    pausedAtMs = null
                    val pausedMs = SystemClock.elapsedRealtime() - since
                    // ライブは停止中に遅延が溜まるため、長く止めていたら最新位置へ追いつく。
                    // 長さ不明の progressive HTTP はシークで最新へ飛べないので、接続し直す
                    if (shouldSeekToLiveEdgeOnResume(isLive, pausedMs)) {
                        p.stop()
                        p.prepare()
                    }
                }

                override fun onPlaybackStateChanged(playbackState: Int) {
                    AppLog.i("audio", "service playbackState=$playbackState")
                    // 再生が始まったら再接続の回数をリセットする
                    if (playbackState == Player.STATE_READY) retryAttempt = 0
                }

                override fun onPlayerError(error: PlaybackException) {
                    AppLog.e(
                        "audio",
                        "service error ${error.errorCodeName}(${error.errorCode}) retryAttempt=$retryAttempt",
                    )
                    if (isIoPlaybackErrorCode(error.errorCode)) {
                        val attempt = retryAttempt + 1
                        val delay = audioRetryDelayMs(attempt)
                        if (delay != null) {
                            retryAttempt = attempt
                            scheduleRetry(p, delay)
                            return
                        }
                    }
                    BackgroundAudio.failed(positionSeconds())
                    // 停止位置は記録済み。前面復帰で二重に足さない
                    p.seekTo(0)
                    stopSelf()
                }
            }
        )
        val metadata =
            MediaMetadata.Builder()
                .setTitle(intent.getStringExtra("title"))
                .setArtist(intent.getStringExtra("subtitle"))
                .build()
        p.setMediaItem(MediaItem.Builder().setUri(url).setMediaMetadata(metadata).build())
        p.prepare()
        p.play()
        return super.onStartCommand(intent, flags, startId)
    }

    /**
     * IO 系エラーの後に、待ち時間を置いてから prepare() し直す。
     *
     * @param p 再接続対象のプレイヤー
     * @param delayMs 待ち時間 (ミリ秒)
     */
    private fun scheduleRetry(p: ExoPlayer, delayMs: Long) {
        cancelRetry()
        val runnable = Runnable {
            retryRunnable = null
            // 新しい再生へ切り替わっていたら何もしない
            if (player === p) p.prepare()
        }
        retryRunnable = runnable
        handler.postDelayed(runnable, delayMs)
    }

    /** 予約済みの再接続を取り消す。 */
    private fun cancelRetry() {
        retryRunnable?.let { handler.removeCallbacks(it) }
        retryRunnable = null
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = session

    fun positionSeconds(): Double = (player?.currentPosition ?: 0L) / 1000.0

    /** 利用者や出力先の切断で停止しているか。 */
    fun isPaused(): Boolean = player?.playWhenReady == false

    override fun onDestroy() {
        AppLog.i("audio", "service onDestroy")
        if (BackgroundAudio.service === this) BackgroundAudio.service = null
        cancelRetry()
        session?.release()
        player?.release()
        session = null
        player = null
        super.onDestroy()
    }
}
