package io.github.stuayu.epgstation.player

import androidx.media3.extractor.metadata.id3.PrivFrame
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TimedMetadataPayloadTest {
    @Test
    fun privFrameIsJoinedAsOwnerNullPrivateData() {
        val payload = TimedMetadataPayload.forPriv("aribb24.js", byteArrayOf(0x80.toByte(), 1, 2))
        val expected =
            "aribb24.js".toByteArray(Charsets.ISO_8859_1) + byteArrayOf(0, 0x80.toByte(), 1, 2)
        assertArrayEquals(expected, payload)
    }

    @Test
    fun privFrameEntryUsesTheSameShape() {
        val entry = PrivFrame("aribb24.js", byteArrayOf(9))
        assertArrayEquals(
            TimedMetadataPayload.forPriv("aribb24.js", byteArrayOf(9)),
            TimedMetadataPayload.fromEntry(entry),
        )
    }

    @Test
    fun otherMetadataIsIgnored() {
        assertNull(
            TimedMetadataPayload.fromEntry(
                androidx.media3.extractor.metadata.id3.TextInformationFrame(
                    "TIT2",
                    null,
                    listOf("x"),
                )
            )
        )
    }
}
