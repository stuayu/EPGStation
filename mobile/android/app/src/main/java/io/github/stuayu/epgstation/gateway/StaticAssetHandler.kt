package io.github.stuayu.epgstation.gateway

import java.io.*
import java.net.*
import java.util.Locale
import okhttp3.*

internal fun Gateway.mime(path: String): String =
    when (path.substringAfterLast('.', "").lowercase(Locale.ROOT)) {
        "html" -> "text/html; charset=utf-8"
        "js",
        "mjs" -> "text/javascript; charset=utf-8"
        "css" -> "text/css; charset=utf-8"
        "json",
        "map" -> "application/json"
        "svg" -> "image/svg+xml"
        "png" -> "image/png"
        "jpg",
        "jpeg" -> "image/jpeg"
        "ico" -> "image/x-icon"
        "woff2" -> "font/woff2"
        "woff" -> "font/woff"
        "wasm" -> "application/wasm"
        else -> "application/octet-stream"
    }

/** 安全なパスの静的ファイルを配信し、処理したかを返す。 */
internal fun Gateway.serveStaticAsset(out: OutputStream, req: Incoming): Boolean {
    val path = req.target.substringBefore('?').removePrefix("/").ifEmpty { "index.html" }
    if (req.method != "GET" && req.method != "HEAD") return false
    if (path.split('/').any { it == ".." || it == "." } || path.contains('%')) return false
    val asset =
        try {
            assets(path)
        } catch (_: IOException) {
            null
        } ?: return false
    asset.use {
        out.write(
            "HTTP/1.1 200 OK\r\nContent-Type: ${mime(path)}\r\nConnection: close\r\n\r\n"
                .toByteArray()
        )
        if (req.method != "HEAD") it.copyTo(out)
        out.flush()
    }
    return true
}
