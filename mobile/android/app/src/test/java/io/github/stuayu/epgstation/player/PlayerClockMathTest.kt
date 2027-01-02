package io.github.stuayu.epgstation.player

import androidx.media3.common.C
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PlayerClockMathTest {
    @Test
    fun durationUnsetIsNull() {
        assertNull(PlayerClockMath.durationSec(C.TIME_UNSET))
        assertNull(PlayerClockMath.durationSec(-1L))
        assertEquals(12.5, PlayerClockMath.durationSec(12_500L)!!, 0.0001)
    }

    @Test
    fun negativePositionsClampToZero() {
        assertEquals(0.0, PlayerClockMath.toSeconds(-300L), 0.0)
        assertEquals(0L, PlayerClockMath.secToMs(-2.0))
        assertEquals(0L, PlayerClockMath.secToMs(Double.NaN))
        assertEquals(1_500L, PlayerClockMath.secToMs(1.5))
    }

    @Test
    fun bufferedSecondsNeverNegative() {
        assertEquals(0.0, PlayerClockMath.bufferedSec(1_000L, 2_000L), 0.0)
        assertEquals(3.0, PlayerClockMath.bufferedSec(5_000L, 2_000L), 0.0001)
    }

    @Test
    fun rateMustBePositiveAndAtMostFour() {
        assertTrue(PlayerClockMath.isValidRate(1.0))
        assertTrue(PlayerClockMath.isValidRate(4.0))
        assertFalse(PlayerClockMath.isValidRate(0.0))
        assertFalse(PlayerClockMath.isValidRate(4.5))
        assertFalse(PlayerClockMath.isValidRate(Double.NaN))
    }

    @Test
    fun periodPositionAddsRemovedWindowStart() {
        // 変換中の録画 HLS は古いセグメントが消えて窓の先頭が進む。消えた分を足して単調に進む位置にする
        assertEquals(72_000L, PlayerClockMath.periodPositionMs(72_000L, 0L))
        assertEquals(204_000L, PlayerClockMath.periodPositionMs(72_000L, 132_000_000L))
        assertEquals(0L, PlayerClockMath.periodPositionMs(-5L, 0L))
    }
}
