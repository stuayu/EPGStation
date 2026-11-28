package io.github.stuayu.epgstation.player

import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import org.junit.Assert.assertEquals
import org.junit.Test

class PlaybackStateMapperTest {
    @Test
    fun mapsPlaybackStatesToNames() {
        assertEquals("idle", PlaybackStateMapper.mapState(Player.STATE_IDLE, false))
        assertEquals("buffering", PlaybackStateMapper.mapState(Player.STATE_BUFFERING, false))
        assertEquals("ready", PlaybackStateMapper.mapState(Player.STATE_READY, false))
        assertEquals("ended", PlaybackStateMapper.mapState(Player.STATE_ENDED, false))
    }

    @Test
    fun errorOverridesAnyPlaybackState() {
        assertEquals("error", PlaybackStateMapper.mapState(Player.STATE_IDLE, true))
        assertEquals("error", PlaybackStateMapper.mapState(Player.STATE_READY, true))
    }

    @Test
    fun unknownStateFallsBackToIdle() {
        assertEquals("idle", PlaybackStateMapper.mapState(999, false))
    }

    @Test
    fun decoderErrorsMapToNoDecoder() {
        assertEquals(
            "NO_DECODER",
            PlaybackStateMapper.mapErrorCode(PlaybackException.ERROR_CODE_DECODER_INIT_FAILED),
        )
        assertEquals(
            "NO_DECODER",
            PlaybackStateMapper.mapErrorCode(PlaybackException.ERROR_CODE_DECODER_QUERY_FAILED),
        )
        assertEquals(
            "NO_DECODER",
            PlaybackStateMapper.mapErrorCode(
                PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED
            ),
        )
    }

    @Test
    fun otherErrorsMapToCategories() {
        assertEquals(
            "DECODE_FAILED",
            PlaybackStateMapper.mapErrorCode(PlaybackException.ERROR_CODE_DECODING_FAILED),
        )
        assertEquals(
            "NETWORK",
            PlaybackStateMapper.mapErrorCode(
                PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED
            ),
        )
        assertEquals(
            "PARSE_FAILED",
            PlaybackStateMapper.mapErrorCode(
                PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED
            ),
        )
        assertEquals("PLAYBACK_FAILED", PlaybackStateMapper.mapErrorCode(1))
    }
}
