package io.github.stuayu.epgstation.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VideoTrackSupportTest {
    @Test
    fun noVideoTrackIsNotUnplayable() {
        assertFalse(VideoTrackSupport.isVideoUnplayable(emptyList()))
    }

    @Test
    fun supportedAndSelectedVideoIsPlayable() {
        val tracks = listOf(VideoTrackState("video/avc", supported = true, selected = true))
        assertFalse(VideoTrackSupport.isVideoUnplayable(tracks))
    }

    @Test
    fun unsupportedVideoIsUnplayable() {
        val tracks = listOf(VideoTrackState("video/mpeg2", supported = false, selected = false))
        assertTrue(VideoTrackSupport.isVideoUnplayable(tracks))
    }

    @Test
    fun supportedButNotSelectedVideoIsUnplayable() {
        val tracks = listOf(VideoTrackState("video/hevc", supported = true, selected = false))
        assertTrue(VideoTrackSupport.isVideoUnplayable(tracks))
    }

    @Test
    fun oneSupportedSelectedTrackAmongManyIsPlayable() {
        val tracks =
            listOf(
                VideoTrackState("video/mpeg2", supported = false, selected = false),
                VideoTrackState("video/avc", supported = true, selected = true),
            )
        assertFalse(VideoTrackSupport.isVideoUnplayable(tracks))
    }

    @Test
    fun describeMimePrefersUnsupportedTrack() {
        val tracks =
            listOf(
                VideoTrackState("video/avc", supported = true, selected = true),
                VideoTrackState("video/mpeg2", supported = false, selected = false),
            )
        assertEquals("video/mpeg2", VideoTrackSupport.describeMime(tracks))
    }

    @Test
    fun describeMimeFallsBackToFirstTrack() {
        val tracks = listOf(VideoTrackState("video/hevc", supported = true, selected = false))
        assertEquals("video/hevc", VideoTrackSupport.describeMime(tracks))
    }

    @Test
    fun describeMimeIsNullWithoutTracksOrMime() {
        assertNull(VideoTrackSupport.describeMime(emptyList()))
        assertNull(
            VideoTrackSupport.describeMime(
                listOf(VideoTrackState(null, supported = false, selected = false))
            )
        )
    }
}
