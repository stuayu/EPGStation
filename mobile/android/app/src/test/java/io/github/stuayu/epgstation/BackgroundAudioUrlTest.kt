package io.github.stuayu.epgstation

import org.junit.Assert.assertEquals
import org.junit.Test

class BackgroundAudioUrlTest {
    @Test
    fun `ライブは bitrate を設定値で上書きし ss を付けない`() {
        assertEquals(
            "http://127.0.0.1:9/api/streams/live/1/aac?audioTrack=main&bitrate=64",
            buildAudioUrl(9, "/api/streams/live/1/aac?audioTrack=main&bitrate=128", 64, null),
        )
    }

    @Test
    fun `原音 (bitrate 0) は bitrate を付けず既存の bitrate も外す`() {
        assertEquals(
            "http://127.0.0.1:9/api/streams/live/1/aac?audioTrack=main",
            buildAudioUrl(9, "/api/streams/live/1/aac?audioTrack=main&bitrate=128", 0, null),
        )
    }

    @Test
    fun `原音の録画は bitrate を付けず ss だけ付ける`() {
        assertEquals(
            "http://127.0.0.1:9/api/streams/recorded/2/aac?audioTrack=main&ss=75",
            buildAudioUrl(9, "/api/streams/recorded/2/aac?audioTrack=main", 0, 75.2),
        )
    }

    @Test
    fun `録画は開始位置を整数秒で付ける`() {
        assertEquals(
            "http://127.0.0.1:9/api/streams/recorded/2/aac?audioTrack=sub&bitrate=128&ss=75",
            buildAudioUrl(9, "/api/streams/recorded/2/aac?audioTrack=sub", 128, 75.9),
        )
    }
}
