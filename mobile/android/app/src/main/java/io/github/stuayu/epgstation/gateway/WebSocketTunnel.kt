package io.github.stuayu.epgstation.gateway

import java.io.*
import java.net.*
import java.util.Locale
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl

internal fun Gateway.websocket(
    local: Socket,
    input: InputStream,
    out: OutputStream,
    req: Incoming,
    upstream: String,
) {
    val u = mapUrl(upstream, req.target).toHttpUrl()
    val raw = Socket()
    raw.connect(InetSocketAddress(u.host, u.port), WEBSOCKET_CONNECT_TIMEOUT_MS)
    val remote =
        if (u.isHttps)
            (SSLSocketFactory.getDefault() as SSLSocketFactory)
                .createSocket(raw, u.host, u.port, true)
                .also { ssl ->
                    val s = ssl as SSLSocket
                    val p = s.sslParameters
                    p.endpointIdentificationAlgorithm = "HTTPS"
                    s.sslParameters = p
                    s.startHandshake()
                }
        else raw
    remote.use { r ->
        val ro = r.getOutputStream()
        val path = u.encodedPath + (u.encodedQuery?.let { "?$it" } ?: "")
        ro.write("${req.method} $path HTTP/1.1\r\nHost: ${u.host}:${u.port}\r\n".toByteArray())
        req.headers
            .filterNot { it.first.lowercase(Locale.ROOT) in excluded }
            .forEach { (k, v) -> ro.write("$k: $v\r\n".toByteArray(Charsets.ISO_8859_1)) }
        ro.write("Connection: Upgrade\r\n".toByteArray())
        authHeaders().forEach { (k, v) -> ro.write("$k: $v\r\n".toByteArray(Charsets.ISO_8859_1)) }
        val cs = jar.loadForRequest(u)
        if (cs.isNotEmpty())
            ro.write(
                ("Cookie: " + cs.joinToString("; ") { "${it.name}=${it.value}" } + "\r\n")
                    .toByteArray()
            )
        ro.write("\r\n".toByteArray())
        ro.flush()
        val ri = BufferedInputStream(r.getInputStream())
        val status = line(ri) ?: throw EOFException()
        val statusCode =
            status.split(' ').getOrNull(1)?.toIntOrNull()
                ?: throw IOException("Invalid upstream response")
        val responseHeaders = mutableListOf<Pair<String, String>>()
        while (true) {
            val l = line(ri) ?: throw EOFException()
            if (l.isEmpty()) break
            val i = l.indexOf(':')
            if (i <= 0 || responseHeaders.size >= MAX_UPSTREAM_HEADERS)
                throw IOException("Invalid upstream headers")
            responseHeaders.add(l.substring(0, i).trim() to l.substring(i + 1).trim())
        }
        val parsedCookies =
            responseHeaders
                .filter { it.first.equals("Set-Cookie", true) }
                .mapNotNull { Cookie.parse(u, it.second) }
        jar.saveFromResponse(u, parsedCookies)
        val location =
            responseHeaders
                .firstOrNull { it.first.equals("Location", true) }
                ?.second
                ?.let { u.resolve(it) }
        if (
            statusCode in 300..399 &&
                location?.host?.endsWith(".cloudflareaccess.com", true) == true
        ) {
            System.err.println("Gateway: Cloudflare Access authentication required")
            reply(
                out,
                401,
                "Unauthorized",
                "{\"gatewayError\":\"authRequired\"}",
                "application/json",
            )
            onAuthRequired?.invoke()
            return
        }
        out.write("$status\r\n".toByteArray(Charsets.ISO_8859_1))
        responseHeaders
            .filterNot { it.first.equals("Set-Cookie", true) }
            .forEach { (k, v) ->
                val value =
                    if (
                        k.equals("Location", true) && location != null && sameOriginUrl(location, u)
                    )
                        localLocation(location)
                    else v
                out.write("$k: $value\r\n".toByteArray(Charsets.ISO_8859_1))
            }
        out.write("\r\n".toByteArray())
        out.flush()
        if (statusCode != 101) return
        local.soTimeout = 0
        r.soTimeout = 0
        val forward =
            pool.submit {
                try {
                    input.copyTo(ro)
                    r.shutdownOutput()
                } catch (_: IOException) {}
            }
        try {
            val buf = ByteArray(TRANSFER_BUFFER_BYTES)
            while (true) {
                val n = ri.read(buf)
                if (n < 0) break
                out.write(buf, 0, n)
                out.flush()
            }
        } finally {
            forward.cancel(true)
            local.close()
        }
    }
}

private const val WEBSOCKET_CONNECT_TIMEOUT_MS = 5000
private const val MAX_UPSTREAM_HEADERS = 200
