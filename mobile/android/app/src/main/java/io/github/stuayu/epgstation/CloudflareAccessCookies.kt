package io.github.stuayu.epgstation

/**
 * Cloudflare Access のブラウザログインで扱う Cookie の純粋関数。Android に依存しない。
 *
 * `CF_Authorization` が認証の本体で、`CF_Binding` があれば一緒に扱う。
 */
object CloudflareAccessCookies {
    const val AUTHORIZATION = "CF_Authorization"
    const val BINDING = "CF_Binding"
    private val NAMES = listOf(AUTHORIZATION, BINDING)

    /**
     * `Cookie` ヘッダー形式 (`a=b; c=d`) から Cloudflare Access の Cookie だけを取り出す。
     *
     * @param header WebView の CookieManager が返した Cookie 文字列。null や空も可
     * @return 名前から値への対応 (対象外の Cookie は含まない)
     */
    fun fromCookieHeader(header: String?): Map<String, String> {
        if (header.isNullOrEmpty()) return emptyMap()
        val result = LinkedHashMap<String, String>()
        header.split(';').forEach { part ->
            val pair = part.trim().split('=', limit = 2)
            if (pair.size == 2 && pair[0] in NAMES && pair[1].isNotEmpty())
                result[pair[0]] = pair[1]
        }
        return result
    }

    /**
     * 保存対象を選ぶ。`CF_Authorization` が無ければ認証として使えないため空を返す。
     *
     * @param cookies [fromCookieHeader] の結果
     * @return 保存する Cookie。`CF_Authorization` が無ければ空
     */
    fun select(cookies: Map<String, String>): Map<String, String> {
        val authorization = cookies[AUTHORIZATION] ?: return emptyMap()
        val result = linkedMapOf(AUTHORIZATION to authorization)
        cookies[BINDING]?.let { result[BINDING] = it }
        return result
    }

    /**
     * Cookie を `Set-Cookie` 形式の文字列にする。`name=value; Domain=<host>; Path=/; Secure; HttpOnly`。
     * 値に区切り文字や空白・改行を含むものは不正とみなして捨てる。
     *
     * @param cookies 名前から値への対応
     * @param host Cookie を発行したホスト名
     * @return `Set-Cookie` の値の並び
     */
    fun toSetCookieHeaders(cookies: Map<String, String>, host: String): List<String> =
        cookies
            .filter { (name, value) -> name in NAMES && isSafeValue(value) }
            .map { (name, value) -> "$name=$value; Domain=$host; Path=/; Secure; HttpOnly" }

    /**
     * WebView から Cloudflare Access の Cookie を消すための `Set-Cookie` 文字列。
     *
     * @return 失効させる `Set-Cookie` の値の並び (対象ホストは呼び出し側が URL で指定する)
     */
    fun toExpireHeaders(): List<String> = NAMES.map { "$it=; Max-Age=0; Path=/; Secure; HttpOnly" }

    private fun isSafeValue(value: String): Boolean =
        value.isNotEmpty() && value.none { it == ';' || it.isWhitespace() }
}
