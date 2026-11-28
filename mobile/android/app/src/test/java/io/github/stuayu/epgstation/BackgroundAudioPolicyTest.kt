package io.github.stuayu.epgstation

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BackgroundAudioPolicyTest {
    @Test
    fun `再接続の待ち時間は 1 2 4 8 16 秒と倍になる`() {
        assertEquals(1000L, audioRetryDelayMs(1))
        assertEquals(2000L, audioRetryDelayMs(2))
        assertEquals(4000L, audioRetryDelayMs(3))
        assertEquals(8000L, audioRetryDelayMs(4))
        assertEquals(16000L, audioRetryDelayMs(5))
    }

    @Test
    fun `再接続は 5 回を超えたら打ち切る`() {
        assertNull(audioRetryDelayMs(6))
        assertNull(audioRetryDelayMs(0))
        assertNull(audioRetryDelayMs(-1))
    }

    @Test
    fun `IO 系のエラーコードだけ再接続の対象にする`() {
        assertTrue(isIoPlaybackErrorCode(2000))
        assertTrue(isIoPlaybackErrorCode(2001))
        assertTrue(isIoPlaybackErrorCode(2002))
        assertTrue(isIoPlaybackErrorCode(2004))
        assertFalse(isIoPlaybackErrorCode(2003))
        assertFalse(isIoPlaybackErrorCode(2007))
        assertFalse(isIoPlaybackErrorCode(1999))
        assertFalse(isIoPlaybackErrorCode(3001))
        assertFalse(isIoPlaybackErrorCode(4001))
    }

    @Test
    fun `ライブは 3 秒を超えて止めていたら最新へ追いつく`() {
        assertTrue(shouldSeekToLiveEdgeOnResume(isLive = true, pausedMs = 3001))
        assertFalse(shouldSeekToLiveEdgeOnResume(isLive = true, pausedMs = 3000))
        assertFalse(shouldSeekToLiveEdgeOnResume(isLive = true, pausedMs = 500))
    }

    @Test
    fun `録画は停止時間が長くても最新へ追いつかない`() {
        assertFalse(shouldSeekToLiveEdgeOnResume(isLive = false, pausedMs = 60000))
    }

    @Test
    fun `ライブの音声 URL を判定する`() {
        assertTrue(isLiveAudioUrl("http://127.0.0.1:9/api/streams/live/1/aac?audioTrack=main"))
        assertFalse(isLiveAudioUrl("http://127.0.0.1:9/api/streams/recorded/2/aac?ss=75"))
        // クエリ文字列の中に文字列が含まれていても録画扱いにする
        assertFalse(
            isLiveAudioUrl("http://127.0.0.1:9/api/streams/recorded/2/aac?x=/api/streams/live/")
        )
    }
}
