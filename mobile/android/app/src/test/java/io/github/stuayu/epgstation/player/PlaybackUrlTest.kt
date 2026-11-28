package io.github.stuayu.epgstation.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PlaybackUrlTest {
    @Test
    fun buildsLoopbackUrlFromRelativePath() {
        assertEquals(
            "http://127.0.0.1:8080/api/streams/live/1/original",
            buildGatewayPlaybackUrl(8080, "/api/streams/live/1/original"),
        )
    }

    @Test
    fun keepsQueryString() {
        assertEquals(
            "http://127.0.0.1:9000/api/videos/3/original?ss=10",
            buildGatewayPlaybackUrl(9000, "/api/videos/3/original?ss=10"),
        )
    }

    @Test
    fun rejectsAbsoluteUrlsAndProtocolRelativePaths() {
        assertNull(buildGatewayPlaybackUrl(8080, "http://example.com/a"))
        assertNull(buildGatewayPlaybackUrl(8080, "//example.com/a"))
        assertNull(buildGatewayPlaybackUrl(8080, "/redirect?to=http://example.com"))
        assertNull(buildGatewayPlaybackUrl(8080, "api/streams"))
    }
}
