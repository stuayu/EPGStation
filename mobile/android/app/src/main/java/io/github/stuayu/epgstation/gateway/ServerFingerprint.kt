package io.github.stuayu.epgstation.gateway

import java.math.BigDecimal
import java.security.MessageDigest

/**
 * `/api/channels` の JSON 配列から接続先の指紋 (SHA-256 の hex 小文字) を作る。
 *
 * 各要素の `"id"` を数値昇順に並べ、改行で連結した文字列を対象にする。配列の並び順には依存しない。 同じ EPGStation を指す LAN と外部 URL は同じ指紋になり、別サーバの
 * LAN へ誤接続したときは一致しない。
 *
 * @param channelsJson `/api/channels` の応答本文 (JSON 配列)
 * @return 指紋 (64 文字の hex 小文字)。空配列の場合は空文字列の SHA-256
 * @throws IllegalArgumentException JSON 配列でない、JSON として不正、または `"id"` が数値でない要素がある場合
 */
fun serverFingerprint(channelsJson: String): String {
    val root = JsonReader(channelsJson).readDocument()
    require(root is List<*>) { "channels must be a JSON array" }
    val ids =
        root
            .map { element ->
                val id = (element as? Map<*, *>)?.get("id")
                require(id is JsonNumber) { "channel id must be a number" }
                BigDecimal(id.literal).stripTrailingZeros()
            }
            .sorted()
    val text = ids.joinToString("\n") { it.toPlainString() }
    return MessageDigest.getInstance("SHA-256")
        .digest(text.toByteArray(Charsets.UTF_8))
        .joinToString("") { "%02x".format(it) }
}

/** JSON の数値を文字列のまま保持する (精度を落とさずに比較するため)。 */
private class JsonNumber(val literal: String)

/** 指紋計算に必要な範囲の JSON 読み取り器。 値はオブジェクト (Map)・配列 (List)・文字列・[JsonNumber]・真偽値・null で表す。 */
private class JsonReader(private val text: String) {
    private var pos = 0

    /** 文書全体を読み、末尾に余計な文字が無いことを確かめる。 */
    fun readDocument(): Any? {
        val value = readValue(0)
        skipWhitespace()
        require(pos == text.length) { "Trailing data in JSON" }
        return value
    }

    private fun readValue(depth: Int): Any? {
        require(depth <= MAX_DEPTH) { "JSON is nested too deeply" }
        skipWhitespace()
        require(pos < text.length) { "Unexpected end of JSON" }
        return when (text[pos]) {
            '{' -> readObject(depth)
            '[' -> readArray(depth)
            '"' -> readString()
            't' -> readLiteral("true", true)
            'f' -> readLiteral("false", false)
            'n' -> readLiteral("null", null)
            else -> readNumber()
        }
    }

    private fun readObject(depth: Int): Map<String, Any?> {
        pos++
        val map = LinkedHashMap<String, Any?>()
        skipWhitespace()
        if (peek() == '}') {
            pos++
            return map
        }
        while (true) {
            skipWhitespace()
            val key = readString()
            skipWhitespace()
            expect(':')
            map[key] = readValue(depth + 1)
            skipWhitespace()
            val c = next()
            if (c == '}') return map
            require(c == ',') { "Invalid JSON object" }
        }
    }

    private fun readArray(depth: Int): List<Any?> {
        pos++
        val list = ArrayList<Any?>()
        skipWhitespace()
        if (peek() == ']') {
            pos++
            return list
        }
        while (true) {
            list.add(readValue(depth + 1))
            skipWhitespace()
            val c = next()
            if (c == ']') return list
            require(c == ',') { "Invalid JSON array" }
        }
    }

    private fun readString(): String {
        expect('"')
        val sb = StringBuilder()
        while (true) {
            val c = next()
            when {
                c == '"' -> return sb.toString()
                c == '\\' ->
                    when (val e = next()) {
                        '"',
                        '\\',
                        '/' -> sb.append(e)
                        'b' -> sb.append('\b')
                        'f' -> sb.append('\u000C')
                        'n' -> sb.append('\n')
                        'r' -> sb.append('\r')
                        't' -> sb.append('\t')
                        'u' -> {
                            require(pos + 4 <= text.length) { "Invalid unicode escape" }
                            val code = text.substring(pos, pos + 4).toIntOrNull(16)
                            require(code != null) { "Invalid unicode escape" }
                            sb.append(code.toChar())
                            pos += 4
                        }
                        else -> throw IllegalArgumentException("Invalid escape in JSON string")
                    }
                c.code < 0x20 -> throw IllegalArgumentException("Control character in JSON string")
                else -> sb.append(c)
            }
        }
    }

    private fun readLiteral(word: String, value: Any?): Any? {
        require(text.startsWith(word, pos)) { "Invalid JSON literal" }
        pos += word.length
        return value
    }

    private fun readNumber(): JsonNumber {
        val start = pos
        while (pos < text.length && text[pos] in NUMBER_CHARS) pos++
        require(pos > start) { "Invalid JSON value" }
        val literal = text.substring(start, pos)
        // 形式が不正な数値 (例: "-", "1.2.3") は BigDecimal が NumberFormatException にする
        BigDecimal(literal)
        return JsonNumber(literal)
    }

    private fun skipWhitespace() {
        while (pos < text.length && text[pos] in WHITESPACE) pos++
    }

    private fun peek(): Char? = if (pos < text.length) text[pos] else null

    private fun next(): Char {
        require(pos < text.length) { "Unexpected end of JSON" }
        return text[pos++]
    }

    private fun expect(c: Char) {
        require(next() == c) { "Expected '$c' in JSON" }
    }

    private companion object {
        const val MAX_DEPTH = 64
        const val NUMBER_CHARS = "+-0123456789.eE"
        const val WHITESPACE = " \t\r\n"
    }
}
