package io.github.stuayu.epgstation.codec

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CodecCapabilitiesTest {
    private fun capability(
        name: String = "OMX.qcom.video.decoder.avc",
        maxWidth: Int? = 1920,
        maxHeight: Int? = 1080,
        maxFps: Double? = 60.0,
    ): DecoderCapability {
        val raw =
            RawDecoderInfo(
                mime = "video/avc",
                name = name,
                apiHardwareAccelerated = null,
                apiSoftwareOnly = null,
                maxWidth = maxWidth,
                maxHeight = maxHeight,
                maxFps = maxFps,
                profileLevels = listOf(ProfileLevel(1, 2)),
            )
        return CodecCapabilities.toCapability(raw, 24)
    }

    @Test
    fun softwareNamePrefixesAreDetected() {
        assertTrue(CodecCapabilities.isSoftwareCodecName("OMX.google.h264.decoder"))
        assertTrue(CodecCapabilities.isSoftwareCodecName("c2.android.avc.decoder"))
        assertFalse(CodecCapabilities.isSoftwareCodecName("OMX.qcom.video.decoder.avc"))
        assertFalse(CodecCapabilities.isSoftwareCodecName("c2.qti.avc.decoder"))
    }

    @Test
    fun belowApi29EstimatesFromName() {
        val software = CodecCapabilities.resolveFlags("OMX.google.hevc.decoder", 24, null, null)
        assertEquals(CodecCapabilities.Flags(false, true, true), software)

        val hardware = CodecCapabilities.resolveFlags("OMX.MTK.VIDEO.DECODER.AVC", 28, null, null)
        assertEquals(CodecCapabilities.Flags(true, false, true), hardware)
    }

    @Test
    fun api29UsesFlagsWithoutEstimation() {
        // API 値があれば名前に関係なくそれを使い、推定フラグは付けない
        val flags = CodecCapabilities.resolveFlags("OMX.google.avc.decoder", 33, false, true)
        assertEquals(CodecCapabilities.Flags(false, true, false), flags)
    }

    @Test
    fun api29WithoutValueFallsBackToEstimate() {
        val flags = CodecCapabilities.resolveFlags("c2.android.hevc.decoder", 29, null, null)
        assertEquals(CodecCapabilities.Flags(false, true, true), flags)
    }

    @Test
    fun missingValuesStayNull() {
        val raw =
            RawDecoderInfo(
                mime = "audio/mp4a-latm",
                name = "OMX.google.aac.decoder",
                apiHardwareAccelerated = null,
                apiSoftwareOnly = null,
                maxWidth = null,
                maxHeight = null,
                maxFps = null,
                profileLevels = emptyList(),
            )
        val capability = CodecCapabilities.toCapability(raw, 24)
        assertNull(capability.maxWidth)
        assertNull(capability.maxHeight)
        assertNull(capability.maxFps)
        assertEquals(false, capability.hardwareAccelerated)
        assertTrue(capability.estimated)
    }

    @Test
    fun interlaced1080iIsPlayableWhenFrameRateFits() {
        // 1080i の 29.97 frame は 60 fps まで扱える端末で再生できる
        assertEquals(true, CodecCapabilities.canPlay(capability(), 1920, 1080, 29.97))
    }

    @Test
    fun frameRateAboveLimitIsRejected() {
        assertEquals(false, CodecCapabilities.canPlay(capability(maxFps = 25.0), 1920, 1080, 29.97))
    }

    @Test
    fun sizeAboveLimitIsRejected() {
        assertEquals(
            false,
            CodecCapabilities.canPlay(
                capability(maxWidth = 1280, maxHeight = 720),
                1920,
                1080,
                29.97,
            ),
        )
    }

    @Test
    fun unknownLimitReturnsNull() {
        assertNull(CodecCapabilities.canPlay(capability(maxFps = null), 1920, 1080, 29.97))
        assertNull(CodecCapabilities.canPlay(capability(maxWidth = null), 1920, 1080, 29.97))
    }

    @Test
    fun largerThanReferenceSizeWithinLimitIsUnknown() {
        // 1080 を超える解像度では 1920x1080 基準の fps を当てられないので判定しない
        assertNull(
            CodecCapabilities.canPlay(
                capability(maxWidth = 3840, maxHeight = 2160),
                3840,
                2160,
                30.0,
            )
        )
    }

    @Test
    fun toCapabilityKeepsProfileLevelsAndMime() {
        val capability = capability()
        assertEquals("video/avc", capability.mime)
        assertEquals(listOf(ProfileLevel(1, 2)), capability.profileLevels)
    }
}
