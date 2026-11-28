package io.github.stuayu.epgstation.player

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ClockThrottleTest {
    @Test
    fun firstCallAlwaysEmits() {
        assertTrue(ClockThrottle().shouldEmit(5_000L))
    }

    @Test
    fun emitsAtMostOncePerSecond() {
        val throttle = ClockThrottle()
        assertTrue(throttle.shouldEmit(0L))
        assertFalse(throttle.shouldEmit(250L))
        assertFalse(throttle.shouldEmit(999L))
        assertTrue(throttle.shouldEmit(1_000L))
        assertFalse(throttle.shouldEmit(1_500L))
        assertTrue(throttle.shouldEmit(2_000L))
    }

    @Test
    fun resetAllowsImmediateEmit() {
        val throttle = ClockThrottle()
        assertTrue(throttle.shouldEmit(0L))
        assertFalse(throttle.shouldEmit(100L))
        throttle.reset()
        assertTrue(throttle.shouldEmit(100L))
    }

    @Test
    fun backwardsClockRestartsTheBaseline() {
        val throttle = ClockThrottle()
        assertTrue(throttle.shouldEmit(10_000L))
        assertTrue(throttle.shouldEmit(9_000L))
        assertFalse(throttle.shouldEmit(9_500L))
        assertTrue(throttle.shouldEmit(10_000L))
    }
}
