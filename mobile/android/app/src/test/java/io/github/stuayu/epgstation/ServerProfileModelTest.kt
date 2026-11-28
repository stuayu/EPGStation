package io.github.stuayu.epgstation

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class ServerProfileModelTest {
    private fun record(id: String, url: String = "https://$id.example.com", port: Int = 0) =
        ServerProfileRecord(id = id, name = id, externalUrl = url, port = port)

    private val legacyJson =
        """{"externalUrl":"https://epg.example.com","subDirectory":"epgs","lanUrl":"http://192.168.1.10:8888","cfId":"cid","cfSecret":"csec","username":"","password":""}"""

    @Test
    fun roundTripKeepsAllFields() {
        val full =
            ServerProfileRecord(
                id = "a",
                name = "自宅 \"本線\"\n二行目 ✓",
                externalUrl = "https://epg.example.com",
                subDirectory = "epgs",
                lanUrl = "http://192.168.1.10:8888",
                cfId = "cid",
                cfSecret = "csec\\x",
                username = "user",
                password = "pa\u0001ss",
                port = 8891,
                fingerprint = "f".repeat(64),
                cfAccessCookies = linkedMapOf("CF_Authorization" to "a.b==", "CF_Binding" to "x"),
            )
        val list = ServerProfileList(selectedId = "a", profiles = listOf(full, record("b")))
        val decoded = ServerProfileJson.decode(ServerProfileJson.encode(list), 0) { "unused" }
        assertEquals(list, decoded)
        assertTrue(ServerProfileJson.isListFormat(ServerProfileJson.encode(list)))
    }

    @Test
    fun legacySingleProfileIsMigratedWithLegacyPort() {
        assertFalse(ServerProfileJson.isListFormat(legacyJson))
        val list = ServerProfileJson.decode(legacyJson, 8891) { "fixed-id" }
        assertEquals("fixed-id", list.selectedId)
        assertEquals(1, list.profiles.size)
        val migrated = list.profiles[0]
        assertEquals("fixed-id", migrated.id)
        assertEquals("epg.example.com", migrated.name)
        assertEquals("https://epg.example.com", migrated.externalUrl)
        assertEquals("epgs", migrated.subDirectory)
        assertEquals("http://192.168.1.10:8888", migrated.lanUrl)
        assertEquals("cid", migrated.cfId)
        assertEquals("csec", migrated.cfSecret)
        assertEquals(8891, migrated.port)
        assertEquals("", migrated.fingerprint)
        assertTrue(migrated.cfAccessCookies.isEmpty())
    }

    @Test
    fun legacyWithoutOptionalFieldsUsesDefaults() {
        val json = """{"externalUrl":"http://192.168.0.5:8888"}"""
        val migrated = ServerProfileJson.decode(json, 0) { "id1" }.profiles[0]
        assertEquals("", migrated.lanUrl)
        assertEquals("", migrated.username)
        assertEquals(0, migrated.port)
        assertEquals("192.168.0.5", migrated.name)
    }

    @Test
    fun legacyNeedsExternalUrl() {
        expectInvalid { ServerProfileJson.decode("{\"subDirectory\":\"x\"}", 0) { "id" } }
    }

    @Test
    fun selectionIsDroppedWhenIdIsUnknown() {
        val json =
            """{"version":2,"selectedId":"nope","profiles":[{"id":"a","externalUrl":"https://a.example.com"}]}"""
        val list = ServerProfileJson.decode(json, 0) { "x" }
        assertNull(list.selectedId)
        assertEquals("a", list.profiles[0].id)
        assertEquals("a.example.com", list.profiles[0].name)
    }

    @Test
    fun invalidJsonIsRejected() {
        expectInvalid { ServerProfileJson.decode("{not json", 0) { "x" } }
        expectInvalid { ServerProfileJson.decode("[1,2]", 0) { "x" } }
        expectInvalid { ServerProfileJson.decode("{\"profiles\":{}}", 0) { "x" } }
    }

    @Test
    fun removingSelectedMovesSelectionToSamePosition() {
        val list = ServerProfileList("b", listOf(record("a"), record("b"), record("c"))).remove("b")
        assertEquals("c", list.selectedId)
        assertEquals(listOf("a", "c"), list.profiles.map { it.id })
    }

    @Test
    fun removingLastSelectedMovesSelectionToPrevious() {
        val list = ServerProfileList("c", listOf(record("a"), record("b"), record("c"))).remove("c")
        assertEquals("b", list.selectedId)
    }

    @Test
    fun removingOnlyProfileClearsSelection() {
        val list = ServerProfileList("a", listOf(record("a"))).remove("a")
        assertNull(list.selectedId)
        assertTrue(list.profiles.isEmpty())
    }

    @Test
    fun removingOtherProfileKeepsSelection() {
        val list = ServerProfileList("a", listOf(record("a"), record("b"))).remove("b")
        assertEquals("a", list.selectedId)
    }

    @Test
    fun selectUnknownIdIsRejected() {
        val list = ServerProfileList(null, listOf(record("a")))
        expectInvalid { list.select("zzz") }
        assertEquals("a", list.select("a").selectedId)
    }

    @Test
    fun upsertReplacesSameIdAndAppendsNew() {
        val base = ServerProfileList("a", listOf(record("a"), record("b")))
        val replaced = base.upsert(record("a", port = 9000))
        assertEquals(listOf("a", "b"), replaced.profiles.map { it.id })
        assertEquals(9000, replaced.find("a")?.port)
        assertEquals("a", replaced.selectedId)
        val appended = base.upsert(record("c"))
        assertEquals(listOf("a", "b", "c"), appended.profiles.map { it.id })
    }

    @Test
    fun updateProfileChangesOnlyTheTarget() {
        val base = ServerProfileList("a", listOf(record("a"), record("b")))
        val updated = base.updateProfile("b") { it.copy(port = 8895) }
        assertEquals(8895, updated.find("b")?.port)
        assertEquals(0, updated.find("a")?.port)
        assertEquals(base, base.updateProfile("missing") { it })
    }

    @Test
    fun cookieHeaderKeepsOnlyCloudflareCookies() {
        val cookies =
            CloudflareAccessCookies.fromCookieHeader(
                "a=1; CF_Authorization=abc.def==; CF_Binding=xyz; other=2"
            )
        assertEquals(mapOf("CF_Authorization" to "abc.def==", "CF_Binding" to "xyz"), cookies)
        assertTrue(CloudflareAccessCookies.fromCookieHeader(null).isEmpty())
        assertTrue(CloudflareAccessCookies.fromCookieHeader("").isEmpty())
    }

    @Test
    fun selectRequiresAuthorizationCookie() {
        assertTrue(CloudflareAccessCookies.select(mapOf("CF_Binding" to "x")).isEmpty())
        assertEquals(
            mapOf("CF_Authorization" to "a"),
            CloudflareAccessCookies.select(mapOf("CF_Authorization" to "a")),
        )
    }

    @Test
    fun setCookieStringsHaveHostAndSecureFlags() {
        val headers =
            CloudflareAccessCookies.toSetCookieHeaders(
                linkedMapOf("CF_Authorization" to "tok", "CF_Binding" to "bind"),
                "epg.example.com",
            )
        assertEquals(
            listOf(
                "CF_Authorization=tok; Domain=epg.example.com; Path=/; Secure; HttpOnly",
                "CF_Binding=bind; Domain=epg.example.com; Path=/; Secure; HttpOnly",
            ),
            headers,
        )
    }

    @Test
    fun setCookieSkipsUnsafeValuesAndOtherNames() {
        val headers =
            CloudflareAccessCookies.toSetCookieHeaders(
                mapOf("CF_Authorization" to "a; Path=/evil", "other" to "x", "CF_Binding" to "ok"),
                "h.example.com",
            )
        assertEquals(
            listOf("CF_Binding=ok; Domain=h.example.com; Path=/; Secure; HttpOnly"),
            headers,
        )
    }

    @Test
    fun cookiesCarryOverOnlyForSameHost() {
        val existing =
            record("a", url = "https://epg.example.com/")
                .copy(cfAccessCookies = mapOf("CF_Authorization" to "tok"))
        assertEquals(
            mapOf("CF_Authorization" to "tok"),
            cookiesForExternalUrl(existing, "https://EPG.example.com:8443"),
        )
        assertTrue(cookiesForExternalUrl(existing, "https://other.example.com").isEmpty())
        assertTrue(cookiesForExternalUrl(null, "https://epg.example.com").isEmpty())
    }

    @Test
    fun hostAndDefaultNameFromUrl() {
        assertEquals("epg.example.com", hostOfUrl("https://EPG.example.com:8443/x"))
        assertEquals("::1", hostOfUrl("http://[::1]:8888"))
        assertNull(hostOfUrl("not a url"))
        assertEquals("EPGStation", defaultProfileName("bad url"))
    }

    private fun expectInvalid(block: () -> Unit) {
        try {
            block()
        } catch (_: IllegalArgumentException) {
            return
        }
        fail("IllegalArgumentException was expected")
    }
}
