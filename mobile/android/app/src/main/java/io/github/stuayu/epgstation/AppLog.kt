package io.github.stuayu.epgstation

import org.json.JSONObject

/**
 * アプリ内ログ画面 (設定 > アプリのログ) に出すログのリングバッファ。
 *
 * 端末を PC につながなくても、再生の不具合の調査に使えるよう、ゲートウェイと映像プレイヤーの要点を残す。 メモリ上だけに持つ (アプリの再起動で消える)。認証値・Cookie・トークンは
 * [redact] で伏せてから保存する。
 */
object AppLog {
    /** 保持する最大行数。超えたら古い行から捨てる */
    const val CAPACITY = 2000

    /** 1 行の最大文字数 */
    const val MESSAGE_MAX = 1000

    enum class Level(val wire: String) {
        DEBUG("debug"),
        INFO("info"),
        WARN("warn"),
        ERROR("error"),
    }

    private class Entry(
        val time: Long,
        val category: String,
        val level: Level,
        val message: String,
    )

    private val lock = Any()
    private val entries = ArrayDeque<Entry>()

    /** 1 行足す。どのスレッドから呼んでもよい。 */
    fun add(level: Level, category: String, message: String) {
        val entry =
            Entry(System.currentTimeMillis(), category, level, redact(message).take(MESSAGE_MAX))
        synchronized(lock) {
            entries.addLast(entry)
            while (entries.size > CAPACITY) entries.removeFirst()
        }
    }

    fun d(category: String, message: String) = add(Level.DEBUG, category, message)

    fun i(category: String, message: String) = add(Level.INFO, category, message)

    fun w(category: String, message: String) = add(Level.WARN, category, message)

    fun e(category: String, message: String) = add(Level.ERROR, category, message)

    /** JS へ返す形 (`time` は epoch ミリ秒)。古い順。 */
    fun snapshot(): List<JSONObject> {
        val copy = synchronized(lock) { entries.toList() }
        return copy.map {
            JSONObject()
                .put("time", it.time)
                .put("category", it.category)
                .put("level", it.level.wire)
                .put("message", it.message)
        }
    }

    fun clear() {
        synchronized(lock) { entries.clear() }
    }

    private val patterns: List<Pair<Regex, String>> =
        listOf(
            Regex("(epgs_gw=)[^;\\s\"']+", RegexOption.IGNORE_CASE) to "$1***",
            Regex(
                "(authorization|cookie|set-cookie|x-epgs-gateway-secret|cf-access-client-(?:id|secret))([\"']?\\s*[:=]\\s*)[^\\r\\n]*",
                RegexOption.IGNORE_CASE,
            ) to "$1$2***",
            Regex(
                "([?&\\s](?:token|secret|password|apikey|api_key|access_token)=)[^&\\s\"']+",
                RegexOption.IGNORE_CASE,
            ) to "$1***",
            Regex("(bearer\\s+)[A-Za-z0-9._~+/=-]+", RegexOption.IGNORE_CASE) to "$1***",
        )

    /** 秘密になりうる値を伏せる (JS の `redactLogText` と同じ規則)。 */
    fun redact(text: String): String =
        patterns.fold(text) { acc, (regex, replacement) -> regex.replace(acc, replacement) }
}
