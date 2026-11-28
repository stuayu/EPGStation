package io.github.stuayu.epgstation.share

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ShareDataUrlTest {
    @Test
    fun acceptsJpegDataUrl() {
        val result = ShareDataUrl.parse("data:image/jpeg;base64,/9j/4AAQ")
        assertTrue(result is ShareDataUrlResult.Ok)
        val ok = result as ShareDataUrlResult.Ok
        assertEquals("image/jpeg", ok.mimeType)
        assertEquals("jpg", ok.extension)
        assertEquals("/9j/4AAQ", ok.base64Payload)
        assertEquals(6L, ok.decodedSize)
    }

    @Test
    fun acceptsPngDataUrlAndPrefixIsCaseInsensitive() {
        val ok = ShareDataUrl.parse("DATA:IMAGE/PNG;base64,iVBORw0K") as ShareDataUrlResult.Ok
        assertEquals("image/png", ok.mimeType)
        assertEquals("png", ok.extension)
    }

    @Test
    fun rejectsNullEmptyAndOtherMimeTypes() {
        assertEquals(error(ShareErrorCode.INVALID_DATA_URL), ShareDataUrl.parse(null))
        assertEquals(error(ShareErrorCode.INVALID_DATA_URL), ShareDataUrl.parse(""))
        assertEquals(
            error(ShareErrorCode.INVALID_DATA_URL),
            ShareDataUrl.parse("data:image/gif;base64,R0lGOD=="),
        )
        assertEquals(
            error(ShareErrorCode.INVALID_DATA_URL),
            ShareDataUrl.parse("data:text/plain;base64,QUFBQQ=="),
        )
        assertEquals(
            error(ShareErrorCode.INVALID_DATA_URL),
            ShareDataUrl.parse("data:image/jpeg,/9j/4AAQ"),
        )
    }

    @Test
    fun rejectsEmptyPayloadAndBadLength() {
        assertEquals(
            error(ShareErrorCode.INVALID_DATA_URL),
            ShareDataUrl.parse("data:image/png;base64,"),
        )
        // 4 の倍数でない
        assertEquals(
            error(ShareErrorCode.INVALID_DATA_URL),
            ShareDataUrl.parse("data:image/png;base64,iVBORw0"),
        )
    }

    @Test
    fun rejectsNonBase64Characters() {
        assertEquals(
            error(ShareErrorCode.INVALID_DATA_URL),
            ShareDataUrl.parse("data:image/png;base64,iVB!Rw0K"),
        )
        // '=' は末尾の詰め物としてだけ許す
        assertEquals(
            error(ShareErrorCode.INVALID_DATA_URL),
            ShareDataUrl.parse("data:image/png;base64,iV=Rw0K"),
        )
        assertEquals(
            error(ShareErrorCode.INVALID_DATA_URL),
            ShareDataUrl.parse("data:image/png;base64,iVBO a0K"),
        )
    }

    @Test
    fun sizeLimitIsInclusiveAtBoundary() {
        // 8 文字で '==' 詰め = 見込み 4 バイト。上限ちょうどは通し、1 バイトでも超えたら弾く
        val atLimit = ShareDataUrl.parse("data:image/png;base64,iVBORw==", maxDecodedBytes = 3)
        assertEquals(error(ShareErrorCode.PAYLOAD_TOO_LARGE), atLimit)
        val ok = ShareDataUrl.parse("data:image/png;base64,iVBORw==", maxDecodedBytes = 4)
        assertTrue(ok is ShareDataUrlResult.Ok)
    }

    @Test
    fun paddingIsCountedInDecodedSize() {
        // 4 文字で '=' 詰め = 3 - 1 = 2 バイト
        val ok = ShareDataUrl.parse("data:image/png;base64,QUE=") as ShareDataUrlResult.Ok
        assertEquals(2L, ok.decodedSize)
    }

    @Test
    fun defaultLimitIs20MiB() {
        assertEquals(20L * 1024 * 1024, ShareDataUrl.MAX_DECODED_BYTES)
    }

    @Test
    fun imageSignatureMatchesDeclaredType() {
        val jpeg = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte())
        val png = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47)
        assertTrue(ShareDataUrl.hasImageSignature("image/jpeg", jpeg))
        assertTrue(ShareDataUrl.hasImageSignature("image/png", png))
        assertFalse(ShareDataUrl.hasImageSignature("image/png", jpeg))
        assertFalse(ShareDataUrl.hasImageSignature("image/jpeg", png))
        assertFalse(ShareDataUrl.hasImageSignature("image/jpeg", byteArrayOf(0xFF.toByte())))
        assertFalse(ShareDataUrl.hasImageSignature("image/gif", png))
    }

    private fun error(code: ShareErrorCode) = ShareDataUrlResult.Error(code)
}
