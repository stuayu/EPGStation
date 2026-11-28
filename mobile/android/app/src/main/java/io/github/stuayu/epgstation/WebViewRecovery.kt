package io.github.stuayu.epgstation

/**
 * WebView の描画プロセス (renderer) が落ちたときの復帰方針を決める純粋関数群。
 *
 * Android 版の Android 依存を含まないため JVM テストで検証できる。
 */
object WebViewRecovery {
    /** 連続クラッシュを数える時間窓 (ミリ秒)。 */
    const val WINDOW_MS = 60_000L

    /** 時間窓の中でこの回数に達したら、hash を引き継がずトップから開く。 */
    const val MAX_CRASHES_IN_WINDOW = 3

    /** 復帰時に開き直す hash の上限長。 */
    private const val MAX_HASH_LENGTH = 2048

    /**
     * 今回のクラッシュを含めて時間窓内の回数を数え、hash を引き継いでよいかを返す。
     *
     * @param crashTimesMs 過去のクラッシュ時刻 (ミリ秒)。今回の時刻は含めない
     * @param nowMs 今回のクラッシュ時刻 (ミリ秒)
     * @return 直前の画面 (hash) を引き継ぐなら true。同じ画面で落ち続けるのを防ぐため、窓内 [MAX_CRASHES_IN_WINDOW] 回に達したら false
     */
    fun shouldRestoreHash(crashTimesMs: List<Long>, nowMs: Long): Boolean {
        val inWindow = crashTimesMs.count { nowMs - it in 0 until WINDOW_MS }
        return inWindow + 1 < MAX_CRASHES_IN_WINDOW
    }

    /**
     * 時間窓の外へ出た過去のクラッシュ時刻を捨てる。
     *
     * @param crashTimesMs 過去のクラッシュ時刻 (ミリ秒)
     * @param nowMs 現在時刻 (ミリ秒)
     * @return 時間窓内の時刻だけを残したリスト
     */
    fun pruneCrashTimes(crashTimesMs: List<Long>, nowMs: Long): List<Long> =
        crashTimesMs.filter { nowMs - it in 0 until WINDOW_MS }

    /**
     * URL から hash (`#` 以降) を取り出す。
     *
     * @param url 現在の URL。null を許容する
     * @return `#/...` 形式の hash。無い・空・`#` だけのときは null
     */
    fun hashOf(url: String?): String? {
        if (url == null) return null
        val index = url.indexOf('#')
        if (index < 0) return null
        val hash = url.substring(index)
        return if (hash.length <= 1) null else hash
    }

    /**
     * 復帰時に開く URL を組み立てる。hash が不正なら origin だけを返す。
     *
     * @param origin ゲートウェイの origin (例: `http://127.0.0.1:8888`)
     * @param hash 引き継ぐ hash。null 可
     * @return origin に hash を付けた URL。hash が `#/` で始まらない・空白や制御文字を含む・長すぎるときは origin のみ
     */
    fun buildRestoreUrl(origin: String, hash: String?): String =
        if (hash != null && isRestorableHash(hash)) origin + hash else origin

    /**
     * hash を復帰に使ってよいかを判定する。
     *
     * @param hash 判定する hash
     * @return `#/` で始まり、長さが上限以内で、空白・制御文字を含まないなら true
     */
    fun isRestorableHash(hash: String): Boolean {
        if (!hash.startsWith("#/")) return false
        if (hash.length > MAX_HASH_LENGTH) return false
        return hash.all { it.code in 0x21..0x7e }
    }
}
