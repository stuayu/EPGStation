package io.github.stuayu.epgstation

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WebViewRecoveryTest {
    private val origin = "http://127.0.0.1:8888"

    @Test
    fun restoresHashOnFirstCrash() {
        assertTrue(WebViewRecovery.shouldRestoreHash(emptyList(), 100_000L))
    }

    @Test
    fun restoresHashOnSecondCrashWithinWindow() {
        assertTrue(WebViewRecovery.shouldRestoreHash(listOf(100_000L), 130_000L))
    }

    @Test
    fun dropsHashWhenThirdCrashWithinWindow() {
        assertFalse(WebViewRecovery.shouldRestoreHash(listOf(100_000L, 120_000L), 150_000L))
    }

    @Test
    fun restoresHashWhenOldCrashesFallOutOfWindow() {
        // 60 秒より前の 2 回は数えない。
        assertTrue(WebViewRecovery.shouldRestoreHash(listOf(0L, 10_000L), 100_000L))
    }

    @Test
    fun pruneKeepsOnlyCrashesInsideWindow() {
        assertEquals(
            listOf(50_000L, 90_000L),
            WebViewRecovery.pruneCrashTimes(listOf(0L, 50_000L, 90_000L), 100_000L),
        )
    }

    @Test
    fun hashOfReturnsFragmentOnly() {
        assertEquals("#/watch/1?x=2", WebViewRecovery.hashOf("http://127.0.0.1:8888/#/watch/1?x=2"))
    }

    @Test
    fun hashOfIgnoresEmptyFragment() {
        assertNull(WebViewRecovery.hashOf("http://127.0.0.1:8888/#"))
        assertNull(WebViewRecovery.hashOf("http://127.0.0.1:8888/"))
        assertNull(WebViewRecovery.hashOf(null))
    }

    @Test
    fun buildRestoreUrlAppendsValidHash() {
        assertEquals("$origin#/guide", WebViewRecovery.buildRestoreUrl(origin, "#/guide"))
    }

    @Test
    fun buildRestoreUrlFallsBackToOriginForInvalidHash() {
        assertEquals(origin, WebViewRecovery.buildRestoreUrl(origin, null))
        assertEquals(origin, WebViewRecovery.buildRestoreUrl(origin, "#guide"))
        assertEquals(origin, WebViewRecovery.buildRestoreUrl(origin, "#/a b"))
        assertEquals(origin, WebViewRecovery.buildRestoreUrl(origin, "#/" + "a".repeat(2048)))
    }
}
