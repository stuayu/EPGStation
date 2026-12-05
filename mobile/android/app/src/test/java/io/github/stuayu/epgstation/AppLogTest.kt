package io.github.stuayu.epgstation

import org.junit.Assert.assertEquals
import org.junit.Test

class AppLogTest {
    @Test
    fun redactsSecrets() {
        assertEquals("Cookie: ***", AppLog.redact("Cookie: epgs_gw=abc; x=1"))
        assertEquals("x-epgs-gateway-secret: ***", AppLog.redact("x-epgs-gateway-secret: dead"))
        assertEquals("GET /api?token=***&x=1", AppLog.redact("GET /api?token=abc&x=1"))
        assertEquals(
            "begin GET /streamfiles/stream0v.m3u8",
            AppLog.redact("begin GET /streamfiles/stream0v.m3u8"),
        )
    }
}
