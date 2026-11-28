package io.github.stuayu.epgstation.share

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ShareCacheCleanupTest {
    private val now = 1_800_000_000_000L

    @Test
    fun keepsFileExactlyAtTwentyFourHours() {
        assertFalse(ShareCacheCleanup.isExpired(now - ShareCacheCleanup.MAX_AGE_MS, now))
    }

    @Test
    fun removesFileOlderThanTwentyFourHours() {
        assertTrue(ShareCacheCleanup.isExpired(now - ShareCacheCleanup.MAX_AGE_MS - 1, now))
    }

    @Test
    fun keepsFreshAndFutureFiles() {
        assertFalse(ShareCacheCleanup.isExpired(now - 1_000, now))
        assertFalse(ShareCacheCleanup.isExpired(now + 60_000, now))
    }
}
