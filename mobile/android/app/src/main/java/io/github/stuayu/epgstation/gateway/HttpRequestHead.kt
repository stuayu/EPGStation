package io.github.stuayu.epgstation.gateway

import java.io.*
import java.net.*
import okhttp3.*

internal data class Incoming(
    val method: String,
    val target: String,
    val headers: List<Pair<String, String>>,
)

internal fun Gateway.line(input: InputStream): String? {
    val out = ByteArrayOutputStream()
    while (out.size() <= MAX_HEADER_LINE_BYTES) {
        val b = input.read()
        if (b < 0) return if (out.size() == 0) null else throw EOFException()
        if (b == 10) return out.toString("ISO-8859-1").trimEnd('\r')
        out.write(b)
    }
    throw IOException("Header line too long")
}

private const val MAX_HEADER_LINE_BYTES = 65536
private const val MAX_HEADERS = 200

internal class InvalidRequestLine : IOException()

/** 要求行とヘッダーを上限付きで読み取る。 */
internal fun Gateway.readRequestHead(input: InputStream): Incoming? {
    val first = line(input)?.split(' ') ?: return null
    if (first.size != 3 || !first[1].startsWith("/") || first[1].startsWith("//"))
        throw InvalidRequestLine()
    val headers = mutableListOf<Pair<String, String>>()
    while (true) {
        val header = line(input) ?: throw EOFException()
        if (header.isEmpty()) break
        val separator = header.indexOf(':')
        if (separator <= 0 || headers.size >= MAX_HEADERS) throw IOException("Invalid headers")
        headers.add(header.substring(0, separator).trim() to header.substring(separator + 1).trim())
    }
    return Incoming(first[0], first[1], headers)
}
