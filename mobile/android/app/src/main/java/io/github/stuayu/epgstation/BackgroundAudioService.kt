package io.github.stuayu.epgstation

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService

class BackgroundAudioService : MediaSessionService() {
    private var player: ExoPlayer? = null
    private var session: MediaSession? = null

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
        session?.release()
        player?.release()
        val http =
            DefaultHttpDataSource.Factory()
                .setDefaultRequestProperties(
                    mapOf("X-EPGS-Gateway-Secret" to (intent.getStringExtra("secret") ?: ""))
                )
        val p =
            ExoPlayer.Builder(this)
                .setMediaSourceFactory(DefaultMediaSourceFactory(this).setDataSourceFactory(http))
                .build()
        player = p
        session = MediaSession.Builder(this, p).build()
        p.addListener(
            object : Player.Listener {
                override fun onIsPlayingChanged(isPlaying: Boolean) {
                    if (isPlaying) BackgroundAudio.ready()
                }

                override fun onPlayerError(error: PlaybackException) {
                    BackgroundAudio.failed()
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

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = session

    fun positionSeconds(): Double = (player?.currentPosition ?: 0L) / 1000.0

    override fun onDestroy() {
        if (BackgroundAudio.service === this) BackgroundAudio.service = null
        session?.release()
        player?.release()
        session = null
        player = null
        super.onDestroy()
    }
}
