package io.github.stuayu.epgstation

import org.junit.Assert.assertEquals
import org.junit.Test

class ConnectionTesterTest {
    @Test
    fun versionUrlJoinsBaseAndSubDirectory() {
        assertEquals(
            "https://epg.example.com/api/version",
            ConnectionTester.versionUrl("https://epg.example.com", ""),
        )
        assertEquals(
            "https://epg.example.com/api/version",
            ConnectionTester.versionUrl(" https://epg.example.com/ ", "  "),
        )
        assertEquals(
            "https://epg.example.com/epgstation/api/version",
            ConnectionTester.versionUrl("https://epg.example.com/", "/epgstation/"),
        )
        assertEquals(
            "http://192.168.1.10:8888/a/b/api/version",
            ConnectionTester.versionUrl("http://192.168.1.10:8888", "a/b"),
        )
    }
}
