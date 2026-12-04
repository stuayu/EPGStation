package io.github.stuayu.epgstation.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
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
}
