package io.github.stuayu.epgstation.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FrameCaptureMathTest {
    @Test
    fun formatDefaultsToJpegAndAcceptsKnownNames() {
        assertEquals(FrameFormat.JPEG, FrameFormat.parse(null))
        assertEquals(FrameFormat.JPEG, FrameFormat.parse("jpeg"))
        assertEquals(FrameFormat.PNG, FrameFormat.parse("png"))
        assertEquals("image/png", FrameFormat.PNG.mimeType)
    }

    @Test
    fun unknownFormatIsRejected() {
        assertNull(FrameFormat.parse("webp"))
        assertNull(FrameFormat.parse("JPEG"))
        assertNull(FrameFormat.parse(""))
    }

    @Test
    fun qualityMapsZeroToOneToPercent() {
        assertEquals(90, FrameCaptureMath.qualityPercent(null))
        assertEquals(0, FrameCaptureMath.qualityPercent(0.0))
        assertEquals(50, FrameCaptureMath.qualityPercent(0.5))
        assertEquals(100, FrameCaptureMath.qualityPercent(1.0))
    }

    @Test
    fun qualityOutOfRangeOrNonFiniteIsRejected() {
        assertNull(FrameCaptureMath.qualityPercent(1.01))
        assertNull(FrameCaptureMath.qualityPercent(-0.1))
        assertNull(FrameCaptureMath.qualityPercent(Double.NaN))
        assertNull(FrameCaptureMath.qualityPercent(Double.POSITIVE_INFINITY))
    }

    @Test
    fun orientedSizeSwapsForQuarterTurns() {
        assertEquals(Pair(1920, 1080), FrameCaptureMath.orientedSize(1920, 1080, 0))
        assertEquals(Pair(1920, 1080), FrameCaptureMath.orientedSize(1920, 1080, 180))
        assertEquals(Pair(1080, 1920), FrameCaptureMath.orientedSize(1920, 1080, 90))
        assertEquals(Pair(1080, 1920), FrameCaptureMath.orientedSize(1920, 1080, 270))
    }

    @Test
    fun outputSizeKeepsAspectRatioWhenShrinking() {
        assertEquals(Pair(960, 540), FrameCaptureMath.outputSize(1920, 1080, 960))
        assertEquals(Pair(1000, 563), FrameCaptureMath.outputSize(3840, 2160, 1000))
    }

    @Test
    fun outputSizeNeverUpscalesOrRequiresMaxWidth() {
        assertEquals(Pair(1920, 1080), FrameCaptureMath.outputSize(1920, 1080, null))
        assertEquals(Pair(1920, 1080), FrameCaptureMath.outputSize(1920, 1080, 1920))
        assertEquals(Pair(1920, 1080), FrameCaptureMath.outputSize(1920, 1080, 3840))
    }

    @Test
    fun outputSizeHeightNeverBecomesZero() {
        assertEquals(Pair(100, 1), FrameCaptureMath.outputSize(10000, 1, 100))
    }

    @Test
    fun outputSizeRejectsEmptySourceOrInvalidMaxWidth() {
        assertNull(FrameCaptureMath.outputSize(0, 1080, null))
        assertNull(FrameCaptureMath.outputSize(1920, 0, null))
        assertNull(FrameCaptureMath.outputSize(1920, 1080, 0))
        assertNull(FrameCaptureMath.outputSize(1920, 1080, -5))
    }

    @Test
    fun captureOptionsAcceptValidCombinations() {
        val defaults = FrameCaptureOptions.create(null, null, null)!!
        assertEquals(FrameFormat.JPEG, defaults.format)
        assertEquals(90, defaults.qualityPercent)
        assertNull(defaults.maxWidth)

        val png = FrameCaptureOptions.create("png", 0.5, 640)!!
        assertEquals(FrameFormat.PNG, png.format)
        assertEquals(50, png.qualityPercent)
        assertEquals(640, png.maxWidth)
    }

    @Test
    fun captureOptionsRejectAnyInvalidField() {
        assertNull(FrameCaptureOptions.create("gif", null, null))
        assertNull(FrameCaptureOptions.create(null, 2.0, null))
        assertNull(FrameCaptureOptions.create(null, null, 0))
        assertTrue(FrameCaptureOptions.create("jpeg", 1.0, 1) != null)
        assertFalse(FrameCaptureOptions.create("png", Double.NaN, null) != null)
    }
}
