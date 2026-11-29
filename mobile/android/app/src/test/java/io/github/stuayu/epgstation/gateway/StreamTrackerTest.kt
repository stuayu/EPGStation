package io.github.stuayu.epgstation.gateway

import okhttp3.OkHttpClient
import okhttp3.Request
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class StreamTrackerTest {
    private fun newCall(path: String) =
        OkHttpClient().newCall(Request.Builder().url("http://127.0.0.1:1$path").build())

    @Test
    fun `パスから映像 音声 その他に分類する`() {
        assertEquals(StreamKind.VIDEO, classifyStream("/api/streams/live/1/m2tsll?mode=0"))
        assertEquals(StreamKind.VIDEO, classifyStream("/api/streams/recorded/2/hls"))
        assertEquals(StreamKind.VIDEO, classifyStream("/streamfiles/a/b.m4s"))
        assertEquals(StreamKind.VIDEO, classifyStream("/epg/streamfiles/a/b.m4s"))
        assertEquals(StreamKind.VIDEO, classifyStream("/api/videos/42"))
        assertEquals(StreamKind.VIDEO, classifyStream("/api/videos/42?Range=bytes%3D0-100"))
        assertEquals(StreamKind.VIDEO, classifyStream("/api/videos/42/original"))
        assertEquals(
            StreamKind.VIDEO,
            classifyStream("/epg/api/videos/42/offline?profile=original-mpeg2"),
        )
        assertEquals(StreamKind.AUDIO, classifyStream("/api/streams/live/1/aac?audioTrack=main"))
        assertEquals(StreamKind.AUDIO, classifyStream("/api/streams/recorded/2/aac"))
        assertEquals(StreamKind.OTHER, classifyStream("/api/videos/42/chapters"))
        assertEquals(StreamKind.OTHER, classifyStream("/api/videos/42/audio-tracks"))
        assertEquals(StreamKind.OTHER, classifyStream("/api/videos/42/thumbnail"))
        assertEquals(StreamKind.OTHER, classifyStream("/epg/videos/42"))
        assertEquals(StreamKind.OTHER, classifyStream("/api/channels"))
        assertEquals(StreamKind.OTHER, classifyStream("/api/streams"))
        assertEquals(StreamKind.OTHER, classifyStream("/api/streams?isHalfWidth=true"))
    }

    @Test
    fun `映像の呼び出しだけを強制切断する`() {
        val tracker = StreamTracker()
        val video = newCall("/api/streams/live/1/m2tsll")
        val audio = newCall("/api/streams/live/1/aac")
        tracker.register(StreamKind.VIDEO, video)
        tracker.register(StreamKind.AUDIO, audio)
        tracker.disconnectVideo()
        assertTrue(video.isCanceled())
        assertFalse(audio.isCanceled())
    }

    @Test
    fun `登録解除した呼び出しは切断されない`() {
        val tracker = StreamTracker()
        val video = newCall("/api/streams/live/1/m2tsll")
        tracker.register(StreamKind.VIDEO, video)
        tracker.unregister(video)
        tracker.disconnectVideo()
        assertFalse(video.isCanceled())
    }

    @Test
    fun `バイト数を分類別に数える`() {
        val tracker = StreamTracker()
        tracker.count(StreamKind.VIDEO, 10)
        tracker.count(StreamKind.VIDEO, 5)
        tracker.count(StreamKind.AUDIO, 7)
        tracker.count(StreamKind.OTHER, 3)
        assertEquals(Triple(15L, 7L, 3L), tracker.snapshot())
    }
}
