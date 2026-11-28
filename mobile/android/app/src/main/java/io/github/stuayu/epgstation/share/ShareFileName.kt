package io.github.stuayu.epgstation.share

/** 保存・共有するファイル名を安全な形へ整える純粋関数群。 */
object ShareFileName {
    /** 名前が空だったときの基本名。 */
    const val DEFAULT_BASE = "epgstation"

    /** 基本名の最大文字数 (コードポイント単位)。拡張子は含まない。 */
    const val MAX_BASE_CODE_POINTS = 100

    /** パス区切りや Windows 系の禁止文字。Android 上でも送信元 PC 由来の名前に混ざりうるため除去する。 */
    private const val UNSAFE_CHARS = "/\\:*?\"<>|"

    /** 基本名の末尾から取り除く拡張子 (付け直すため)。 */
    private val KNOWN_EXTENSIONS = listOf(".jpeg", ".jpg", ".png")

    /**
     * 任意の文字列を、拡張子付きの安全なファイル名にする。
     *
     * パス区切り・制御文字は `_` に置き換え、先頭のドット (隠しファイルや `..`) は取り除く。既知の画像拡張子は 一度外してから [extension] を付け直す。
     *
     * @param raw 元の名前 (null や空なら [DEFAULT_BASE])
     * @param extension 拡張子 (ドットなし。例: `jpg`)
     * @return `基本名.拡張子`
     */
    fun sanitize(raw: String?, extension: String): String {
        val replaced = StringBuilder()
        for (c in raw.orEmpty()) {
            val unsafe = c.code < 0x20 || c.code == 0x7f || UNSAFE_CHARS.indexOf(c) >= 0
            replaced.append(if (unsafe) '_' else c)
        }
        var base = trimEdges(replaced.toString())
        KNOWN_EXTENSIONS.firstOrNull { base.endsWith(it, ignoreCase = true) }
            ?.let { base = trimEdges(base.dropLast(it.length)) }
        base = truncate(base)
        if (base.isEmpty()) base = DEFAULT_BASE
        return "$base.$extension"
    }

    /**
     * 既存の名前と衝突しないよう、必要なら `基本名-連番.拡張子` を返す。
     *
     * @param name 候補のファイル名 (`基本名.拡張子`)
     * @param exists 名前が既に存在するかを返す判定
     * @return 衝突しない名前
     */
    fun dedupe(name: String, exists: (String) -> Boolean): String {
        if (!exists(name)) return name
        val dot = name.lastIndexOf('.')
        val base = if (dot > 0) name.substring(0, dot) else name
        val ext = if (dot > 0) name.substring(dot) else ""
        var index = 1
        while (true) {
            val candidate = "$base-$index$ext"
            if (!exists(candidate)) return candidate
            index++
        }
    }

    /** 先頭・末尾の空白とドットを取り除く。 */
    private fun trimEdges(value: String): String {
        return value.trim { it == ' ' || it == '.' }.trim { it == ' ' || it == '.' }
    }

    /** コードポイント単位で [MAX_BASE_CODE_POINTS] 以内に切り詰める。 */
    private fun truncate(value: String): String {
        val codePoints = value.codePoints().toArray()
        if (codePoints.size <= MAX_BASE_CODE_POINTS) return value
        return String(codePoints, 0, MAX_BASE_CODE_POINTS)
    }
}
