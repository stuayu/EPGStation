package io.github.stuayu.epgstation

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ConnectionUrlTest {
    @Test
    fun credentialsAllowedForPrivateAndLocalHosts() {
        listOf(
                "http://10.1.2.3",
                "http://172.16.1.2",
                "http://192.168.1.1:8888",
                "http://127.0.0.1",
                "http://169.254.1.2",
                "http://[::1]",
                "http://[fc00::1]",
                "http://[fe80::1]",
                "http://epg.local",
                "http://localhost",
            )
            .forEach { assertTrue(it, isConnectionUrlAllowed(it, true)) }
    }

    @Test
    fun credentialsRejectedForPublicHttp() {
        listOf(
                "http://example.com",
                "http://8.8.8.8",
                "http://172.32.0.1",
                "http://[2001:4860:4860::8888]",
                "http://evil-local.example",
            )
            .forEach { assertFalse(it, isConnectionUrlAllowed(it, true)) }
    }

    @Test
    fun publicHttpWithoutCredentialsAndHttpsAreAllowed() {
        assertTrue(isConnectionUrlAllowed("http://example.com", false))
        assertTrue(isConnectionUrlAllowed("https://example.com", true))
    }

    @Test
    fun malformedUrlsAreRejected() {
        listOf(
                "ftp://example.com",
                "http://user:pass@example.com",
                "http://example.com/?token=1",
                "http://example.com/#a",
                "http://",
            )
            .forEach { assertFalse(it, isConnectionUrlAllowed(it, false)) }
    }
}
