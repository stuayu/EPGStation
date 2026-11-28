package io.github.stuayu.epgstation.gateway

import java.security.MessageDigest
import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Test

class ServerFingerprintTest {
    private fun sha256Hex(text: String): String =
        MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8)).joinToString(
            ""
        ) {
            "%02x".format(it)
        }

    @Test
    fun `配列の並び順に依存しない`() {
        assertEquals(
            serverFingerprint("""[{"id":10},{"id":2},{"id":1}]"""),
            serverFingerprint("""[{"id":1},{"id":10},{"id":2}]"""),
        )
    }

    @Test
    fun `id を数値昇順に改行で連結した文字列の SHA-256 になる`() {
        // 文字列順なら "10\n1\n2" になるため、数値として並んでいることを確かめる
        assertEquals(sha256Hex("1\n2\n10"), serverFingerprint("""[{"id":10},{"id":2},{"id":1}]"""))
    }

    @Test
    fun `空配列は空文字列の SHA-256 になる`() {
        assertEquals(
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            serverFingerprint("[]"),
        )
        assertEquals(sha256Hex(""), serverFingerprint(" [ ] "))
    }

    @Test
    fun `他のフィールドや入れ子の id は無視し値の表記ゆれを吸収する`() {
        val json =
            """[{"name":"a\"bあ","id":3,"extra":{"id":99},"list":[1,true,null]},{"id":1.0,"x":-1.5e2}]"""
        assertEquals(sha256Hex("1\n3"), serverFingerprint(json))
    }

    @Test
    fun `配列でない JSON と不正な JSON は拒否する`() {
        listOf(
                "{}",
                """[{"name":"x"}]""",
                """[{"id":"1"}]""",
                "[",
                "[] x",
                """[{"id":1},]""",
                "[".repeat(100) + "]".repeat(100),
            )
            .forEach { input ->
                try {
                    serverFingerprint(input)
                    fail("拒否されるべき入力: $input")
                } catch (_: IllegalArgumentException) {}
            }
    }
}
