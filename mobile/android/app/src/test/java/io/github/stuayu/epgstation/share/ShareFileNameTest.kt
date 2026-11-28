package io.github.stuayu.epgstation.share

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ShareFileNameTest {
    @Test
    fun appendsExtension() {
        assertEquals("program.jpg", ShareFileName.sanitize("program", "jpg"))
    }

    @Test
    fun replacesKnownExtensionWithTargetExtension() {
        assertEquals("shot.jpg", ShareFileName.sanitize("shot.png", "jpg"))
        assertEquals("shot.png", ShareFileName.sanitize("shot.JPEG", "png"))
        assertEquals("shot.jpg", ShareFileName.sanitize("shot.jpg", "jpg"))
    }

    @Test
    fun keepsUnknownExtensionAsPartOfName() {
        assertEquals("a.b.c.jpg", ShareFileName.sanitize("a.b.c", "jpg"))
    }

    @Test
    fun replacesPathSeparatorsAndControlCharacters() {
        val name = ShareFileName.sanitize("../../etc/pass\\wd\n\u0001", "png")
        assertFalse(name.contains('/'))
        assertFalse(name.contains('\\'))
        assertFalse(name.any { it.code < 0x20 })
        assertTrue(name.endsWith(".png"))
        assertEquals(
            "_.._etc_pass_wd__.png",
            ShareFileName.sanitize("../../etc/pass\\wd\n\u0001", "png"),
        )
    }

    @Test
    fun replacesWindowsReservedCharacters() {
        assertEquals("a_b_c_d_e_f_g_h.jpg", ShareFileName.sanitize("a:b*c?d\"e<f>g|h", "jpg"))
    }

    @Test
    fun stripsLeadingDotsAndSpaces() {
        assertEquals("hidden.jpg", ShareFileName.sanitize("  ..hidden", "jpg"))
    }

    @Test
    fun fallsBackToDefaultWhenEmpty() {
        assertEquals("epgstation.jpg", ShareFileName.sanitize(null, "jpg"))
        assertEquals("epgstation.jpg", ShareFileName.sanitize("", "jpg"))
        assertEquals("epgstation.png", ShareFileName.sanitize("...  ", "png"))
        assertEquals("png.jpg", ShareFileName.sanitize(".png", "jpg"))
    }

    @Test
    fun truncatesBaseByCodePoints() {
        // サロゲートペア (1 コードポイント) を途中で割らない
        val long = "😀".repeat(ShareFileName.MAX_BASE_CODE_POINTS + 5)
        val name = ShareFileName.sanitize(long, "jpg")
        assertEquals("😀".repeat(ShareFileName.MAX_BASE_CODE_POINTS) + ".jpg", name)
    }

    @Test
    fun dedupeAddsIndexWhenNameExists() {
        val existing = setOf("a.jpg", "a-1.jpg")
        assertEquals("b.jpg", ShareFileName.dedupe("b.jpg") { it in existing })
        assertEquals("a-2.jpg", ShareFileName.dedupe("a.jpg") { it in existing })
    }
}
