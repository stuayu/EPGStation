package io.github.stuayu.epgstation.player

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StreamKeeperTest {
    @Test
    fun streamIdIsTakenFromTheMediaPlaylistPath() {
        assertEquals(0, HlsStreamPath.streamId("/streamfiles/stream0.m3u8"))
        assertEquals(12, HlsStreamPath.streamId("/streamfiles/stream12.m3u8?playbackSessionId=abc"))
    }

    @Test
    fun variantPlaylistsAndOtherPathsAreIgnored() {
        assertNull(HlsStreamPath.streamId("/streamfiles/stream0v.m3u8"))
        assertNull(HlsStreamPath.streamId("/streamfiles/stream.m3u8"))
        assertNull(HlsStreamPath.streamId("/streamfiles/streamx.m3u8"))
        assertNull(HlsStreamPath.streamId("/api/videos/1"))
        assertNull(HlsStreamPath.streamId("/streamfiles/stream0.mp4"))
    }

    @Test
    fun firstStartSendsAndRepeatedStartAndStopAreSafe() {
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        val finished = CountDownLatch(1)
        val calls = AtomicInteger(0)
        val timer =
            StreamKeepSchedule(1L, TimeUnit.MILLISECONDS) {
                calls.incrementAndGet()
                started.countDown()
                release.await(2L, TimeUnit.SECONDS)
                finished.countDown()
            }
        try {
            timer.start()
            timer.start()
            assertTrue(started.await(2L, TimeUnit.SECONDS))
            timer.stop()
            timer.stop()
            timer.start()
            release.countDown()
            assertTrue(finished.await(2L, TimeUnit.SECONDS))
            assertEquals(1, calls.get())
        } finally {
            release.countDown()
            timer.stop()
        }
    }
}
