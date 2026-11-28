package io.github.stuayu.epgstation

/**
 * 接続先一覧の JSON 直列化と、旧形式 (単一プロファイル) からの移行。Android に依存しない純粋関数で、JVM テストから直接呼ぶ。
 *
 * 新形式: `{"version":2,"selectedId":"...","profiles":[...]}`。旧形式は `externalUrl` を持つ単一の JSON オブジェクトで、
 * 旧ポートは別の保存領域にあったため引数で受け取る。
 */
object ServerProfileJson {
    private const val VERSION = 2
    private const val KEY_PROFILES = "profiles"

    /**
     * 保存文字列が新形式の一覧かどうか。旧形式なら false を返す。
     *
     * @param text 復号済みの JSON 文字列
     * @return 新形式なら true
     * @throws IllegalArgumentException JSON オブジェクトとして解釈できないとき
     */
    fun isListFormat(text: String): Boolean = parseRoot(text).containsKey(KEY_PROFILES)

    /**
     * 保存文字列から一覧を読む。新形式はそのまま読み、旧形式は単一の接続先へ移行する。
     *
     * @param text 復号済みの JSON 文字列
     * @param legacyPort 旧形式で別に保存していたポート (新形式では使わない)
     * @param newId 旧形式の移行で割り当てる id を返す関数
     * @return 接続先一覧
     * @throws IllegalArgumentException 形式が不正なとき
     */
    fun decode(text: String, legacyPort: Int, newId: () -> String): ServerProfileList {
        val root = parseRoot(text)
        if (root.containsKey(KEY_PROFILES)) return decodeList(root)
        return migrateLegacy(root, legacyPort, newId())
    }

    /**
     * 一覧を JSON 文字列にする。
     *
     * @param list 接続先一覧
     * @return JSON 文字列
     */
    fun encode(list: ServerProfileList): String {
        val root =
            linkedMapOf<String, Any?>(
                "version" to VERSION,
                "selectedId" to list.selectedId,
                KEY_PROFILES to list.profiles.map { recordToMap(it) },
            )
        return StringBuilder().also { writeJson(root, it) }.toString()
    }

    private fun decodeList(root: Map<String, Any?>): ServerProfileList {
        val items =
            root[KEY_PROFILES] as? List<*>
                ?: throw IllegalArgumentException("profiles must be an array")
        val records =
            items.map { item ->
                val map =
                    item as? Map<*, *>
                        ?: throw IllegalArgumentException("profile must be an object")
                recordFromMap(map, null)
            }
        val selected = (root["selectedId"] as? String)?.takeIf { id -> records.any { it.id == id } }
        return ServerProfileList(selected, records)
    }

    private fun migrateLegacy(
        root: Map<String, Any?>,
        legacyPort: Int,
        id: String,
    ): ServerProfileList {
        val record = recordFromMap(root, Pair(id, legacyPort))
        return ServerProfileList(record.id, listOf(record))
    }

    /** 旧形式の移行時は [legacy] に id とポートを渡す。新形式の要素では null。 */
    private fun recordFromMap(map: Map<*, *>, legacy: Pair<String, Int>?): ServerProfileRecord {
        val externalUrl =
            string(map, "externalUrl") ?: throw IllegalArgumentException("externalUrl is required")
        val id =
            legacy?.first ?: string(map, "id") ?: throw IllegalArgumentException("id is required")
        val port = legacy?.second ?: (map["port"] as? Number)?.toInt() ?: 0
        val cookies =
            (map["cfAccessCookies"] as? Map<*, *>)
                ?.entries
                ?.mapNotNull { (k, v) -> if (k is String && v is String) k to v else null }
                ?.toMap()
                .orEmpty()
        return ServerProfileRecord(
            id = id,
            name = string(map, "name")?.ifEmpty { null } ?: defaultProfileName(externalUrl),
            externalUrl = externalUrl,
            subDirectory = string(map, "subDirectory").orEmpty(),
            lanUrl = string(map, "lanUrl").orEmpty(),
            cfId = string(map, "cfId").orEmpty(),
            cfSecret = string(map, "cfSecret").orEmpty(),
            username = string(map, "username").orEmpty(),
            password = string(map, "password").orEmpty(),
            port = port,
            fingerprint = string(map, "fingerprint").orEmpty(),
            cfAccessCookies = cookies,
        )
    }

    private fun recordToMap(record: ServerProfileRecord): Map<String, Any?> =
        linkedMapOf(
            "id" to record.id,
            "name" to record.name,
            "externalUrl" to record.externalUrl,
            "subDirectory" to record.subDirectory,
            "lanUrl" to record.lanUrl,
            "cfId" to record.cfId,
            "cfSecret" to record.cfSecret,
            "username" to record.username,
            "password" to record.password,
            "port" to record.port,
            "fingerprint" to record.fingerprint,
            "cfAccessCookies" to record.cfAccessCookies,
        )

    private fun string(map: Map<*, *>, key: String): String? = map[key] as? String

    private fun parseRoot(text: String): Map<String, Any?> {
        @Suppress("UNCHECKED_CAST")
        return JsonParser(text).parseDocument() as? Map<String, Any?>
            ?: throw IllegalArgumentException("root must be an object")
    }

    private fun writeJson(value: Any?, out: StringBuilder) {
        when (value) {
            null -> out.append("null")
            is String -> writeString(value, out)
            is Boolean -> out.append(value.toString())
            is Number -> out.append(value.toString())
            is Map<*, *> -> {
                out.append('{')
                value.entries.forEachIndexed { i, (k, v) ->
                    if (i > 0) out.append(',')
                    writeString(k as String, out)
                    out.append(':')
                    writeJson(v, out)
                }
                out.append('}')
            }
            is List<*> -> {
                out.append('[')
                value.forEachIndexed { i, v ->
                    if (i > 0) out.append(',')
                    writeJson(v, out)
                }
                out.append(']')
            }
            else -> throw IllegalArgumentException("Unsupported JSON value")
        }
    }

    private fun writeString(value: String, out: StringBuilder) {
        out.append('"')
        value.forEach { c ->
            when {
                c == '"' -> out.append("\\\"")
                c == '\\' -> out.append("\\\\")
                c == '\n' -> out.append("\\n")
                c == '\r' -> out.append("\\r")
                c == '\t' -> out.append("\\t")
                c < ' ' -> out.append("\\u%04x".format(c.code))
                else -> out.append(c)
            }
        }
        out.append('"')
    }
}

/** 標準ライブラリだけで書く最小限の JSON 読み取り。オブジェクト・配列・文字列・数値・真偽値・null を扱う。 */
private class JsonParser(private val text: String) {
    private var pos = 0

    fun parseDocument(): Any? {
        val value = parseValue()
        skipWhitespace()
        require(pos == text.length) { "Trailing characters in JSON" }
        return value
    }

    private fun parseValue(): Any? {
        skipWhitespace()
        require(pos < text.length) { "Unexpected end of JSON" }
        return when (text[pos]) {
            '{' -> parseObject()
            '[' -> parseArray()
            '"' -> parseString()
            't' -> parseLiteral("true", true)
            'f' -> parseLiteral("false", false)
            'n' -> parseLiteral("null", null)
            else -> parseNumber()
        }
    }

    private fun parseObject(): Map<String, Any?> {
        pos++
        val map = LinkedHashMap<String, Any?>()
        skipWhitespace()
        if (peek() == '}') {
            pos++
            return map
        }
        while (true) {
            skipWhitespace()
            val key = parseString()
            skipWhitespace()
            expect(':')
            map[key] = parseValue()
            skipWhitespace()
            when (next()) {
                ',' -> continue
                '}' -> return map
                else -> throw IllegalArgumentException("Invalid JSON object")
            }
        }
    }

    private fun parseArray(): List<Any?> {
        pos++
        val list = ArrayList<Any?>()
        skipWhitespace()
        if (peek() == ']') {
            pos++
            return list
        }
        while (true) {
            list.add(parseValue())
            skipWhitespace()
            when (next()) {
                ',' -> continue
                ']' -> return list
                else -> throw IllegalArgumentException("Invalid JSON array")
            }
        }
    }

    private fun parseString(): String {
        expect('"')
        val sb = StringBuilder()
        while (true) {
            val c = next()
            when (c) {
                '"' -> return sb.toString()
                '\\' ->
                    when (next()) {
                        '"' -> sb.append('"')
                        '\\' -> sb.append('\\')
                        '/' -> sb.append('/')
                        'b' -> sb.append('\b')
                        'f' -> sb.append('\u000c')
                        'n' -> sb.append('\n')
                        'r' -> sb.append('\r')
                        't' -> sb.append('\t')
                        'u' -> {
                            require(pos + 4 <= text.length) { "Invalid unicode escape" }
                            sb.append(text.substring(pos, pos + 4).toInt(16).toChar())
                            pos += 4
                        }
                        else -> throw IllegalArgumentException("Invalid escape")
                    }
                else -> sb.append(c)
            }
        }
    }

    private fun parseNumber(): Any {
        val start = pos
        while (pos < text.length && text[pos] in "+-0123456789.eE") pos++
        val token = text.substring(start, pos)
        require(token.isNotEmpty()) { "Invalid JSON value" }
        return if (token.any { it == '.' || it == 'e' || it == 'E' }) token.toDouble()
        else token.toLong()
    }

    private fun parseLiteral(word: String, value: Any?): Any? {
        require(text.startsWith(word, pos)) { "Invalid JSON literal" }
        pos += word.length
        return value
    }

    private fun skipWhitespace() {
        while (pos < text.length && text[pos].isWhitespace()) pos++
    }

    private fun peek(): Char? = if (pos < text.length) text[pos] else null

    private fun next(): Char {
        require(pos < text.length) { "Unexpected end of JSON" }
        return text[pos++]
    }

    private fun expect(c: Char) {
        require(next() == c) { "Expected $c in JSON" }
    }
}
