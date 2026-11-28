package io.github.stuayu.epgstation.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PixelRectTest {
    @Test
    fun convertsCssPixelsByDensity() {
        val rect = cssRectToPixels(10.0, 20.0, 360.0, 202.5, 2.625f)
        assertEquals(PixelRect(26, 53, 945, 532), rect)
        assertTrue(rect.visible)
    }

    @Test
    fun identityDensityKeepsValues() {
        assertEquals(PixelRect(0, 0, 320, 180), cssRectToPixels(0.0, 0.0, 320.0, 180.0, 1f))
    }

    @Test
    fun negativeAndNanValuesClampToZero() {
        assertEquals(PixelRect(0, 0, 0, 0), cssRectToPixels(-5.0, Double.NaN, -1.0, -0.0, 3f))
    }

    @Test
    fun zeroWidthOrHeightIsHidden() {
        assertFalse(cssRectToPixels(0.0, 0.0, 0.0, 100.0, 2f).visible)
        assertFalse(cssRectToPixels(0.0, 0.0, 100.0, 0.0, 2f).visible)
    }

    @Test
    fun infiniteValueDoesNotOverflow() {
        val rect = cssRectToPixels(0.0, 0.0, Double.POSITIVE_INFINITY, 1.0, 1f)
        assertEquals(Int.MAX_VALUE, rect.width)
    }
}
