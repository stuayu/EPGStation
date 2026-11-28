package io.github.stuayu.epgstation

import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.net.URI

/** 認証情報を伴う平文接続はローカルな接続先だけを許可する。DNS 照会は行わない。 */
fun isConnectionUrlAllowed(value: String, hasCredentials: Boolean): Boolean {
    val uri =
        try {
            URI(value)
        } catch (_: Exception) {
            return false
        }
    val scheme = uri.scheme?.lowercase() ?: return false
    val host = uri.host?.lowercase()?.removePrefix("[")?.removeSuffix("]") ?: return false
    if (
        scheme !in listOf("http", "https") ||
            host.isEmpty() ||
            uri.userInfo != null ||
            uri.query != null ||
            uri.fragment != null
    )
        return false
    if (scheme == "https" || !hasCredentials) return true
    if (host == "localhost" || host.endsWith(".local")) return true
    // 数値アドレス以外を InetAddress に渡さず、DNS の結果に依存しない。
    val ipv4 = host.matches(Regex("[0-9]{1,3}(\\.[0-9]{1,3}){3}"))
    val ipv6 = ':' in host && host.matches(Regex("[0-9a-f:.]+"))
    if (!ipv4 && !ipv6) return false
    val address =
        try {
            InetAddress.getByName(host)
        } catch (_: Exception) {
            return false
        }
    return when (address) {
        is Inet4Address -> {
            val bytes = address.address.map { it.toInt() and 0xff }
            bytes[0] == 10 ||
                bytes[0] == 127 ||
                (bytes[0] == 172 && bytes[1] in 16..31) ||
                (bytes[0] == 192 && bytes[1] == 168) ||
                (bytes[0] == 169 && bytes[1] == 254)
        }
        is Inet6Address -> {
            val bytes = address.address
            address.isLoopbackAddress ||
                (bytes[0].toInt() and 0xfe) == 0xfc ||
                ((bytes[0].toInt() and 0xff) == 0xfe && (bytes[1].toInt() and 0xc0) == 0x80)
        }
        else -> false
    }
}
