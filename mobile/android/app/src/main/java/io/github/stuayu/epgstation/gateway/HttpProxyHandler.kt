package io.github.stuayu.epgstation.gateway

import io.github.stuayu.epgstation.AppLog
import java.io.*
import java.net.*
import java.util.Locale
import java.util.concurrent.CountDownLatch
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaTypeOrNull

internal val excluded =
    setOf(
        "host",
        "connection",
        "proxy-connection",
        "transfer-encoding",
        "content-length",
        "cookie",
        "x-epgs-gateway-secret",
        "authorization",
        "cf-access-client-id",
        "cf-access-client-secret",
    )

internal fun Gateway.proxy(input: InputStream, out: OutputStream, req: Incoming, upstream: String) {
    val url = mapUrl(upstream, req.target)
    val original = upstream.toHttpUrl()
    val chunked =
        req.headers.any {
            it.first.equals("Transfer-Encoding", true) && it.second.equals("chunked", true)
        }
    val length =
        req.headers.firstOrNull { it.first.equals("Content-Length", true) }?.second?.toLongOrNull()
            ?: 0L
    if (length < 0) throw IOException("Invalid length")
    val bodyDone = CountDownLatch(1)
    val body =
        if (req.method in listOf("POST", "PUT", "PATCH") || length > 0 || chunked)
            object : RequestBody() {
                // 本文はクライアントのソケットから逐次読むので再送できない。OkHttp に
                // 接続失敗時の自動再試行で本文を送り直させない (変更系 API の二重実行も防ぐ)
                override fun isOneShot() = true

                override fun contentType() =
                    req.headers
                        .firstOrNull { it.first.equals("Content-Type", true) }
                        ?.second
                        ?.toMediaTypeOrNull()

                override fun contentLength() = if (chunked) -1L else length

                override fun writeTo(sink: okio.BufferedSink) {
                    try {
                        if (chunked) {
                            while (true) {
                                val size =
                                    (line(input) ?: throw EOFException())
                                        .substringBefore(';')
                                        .trim()
                                        .toLong(16)
                                if (size == 0L) {
                                    while (!(line(input) ?: throw EOFException()).isEmpty()) {}
                                    break
                                }
                                var remaining = size
                                val data = ByteArray(TRANSFER_BUFFER_BYTES)
                                while (remaining > 0) {
                                    val n =
                                        input.read(
                                            data,
                                            0,
                                            minOf(remaining, data.size.toLong()).toInt(),
                                        )
                                    if (n < 0) throw EOFException()
                                    sink.write(data, 0, n)
                                    remaining -= n
                                }
                                if (line(input) != "") throw IOException("Invalid chunk")
                            }
                            return
                        }
                        var left = length
                        val buf = ByteArray(TRANSFER_BUFFER_BYTES)
                        while (left > 0) {
                            val n = input.read(buf, 0, minOf(left, buf.size.toLong()).toInt())
                            if (n < 0) throw EOFException()
                            sink.write(buf, 0, n)
                            left -= n
                        }
                    } finally {
                        bodyDone.countDown()
                    }
                }
            }
        else null
    if (body == null) bodyDone.countDown()
    val activeCall = java.util.concurrent.atomic.AtomicReference<Call>()
    val disconnected = java.util.concurrent.atomic.AtomicBoolean(false)
    pool.execute {
        try {
            bodyDone.await()
            while (input.read() != -1) {
                /* no HTTP keep-alive */
            }
            disconnected.set(true)
            activeCall.get()?.cancel()
        } catch (_: Exception) {
            disconnected.set(true)
            activeCall.get()?.cancel()
        }
    }
    run {
        val target = url.toHttpUrl()
        val sameOrigin =
            target.scheme == original.scheme &&
                target.host == original.host &&
                target.port == original.port
        val b = Request.Builder().url(target)
        val authNames = authHeaders().keys.map { it.lowercase(Locale.ROOT) }.toSet()
        req.headers
            .filterNot {
                it.first.lowercase(Locale.ROOT) in excluded ||
                    it.first.lowercase(Locale.ROOT) in authNames
            }
            .forEach { (k, v) -> b.addHeader(k, v) }
        if (sameOrigin) authHeaders().forEach { (k, v) -> b.header(k, v) }
        b.method(req.method, body)
        val call =
            (if (sameOrigin) client
                else client.newBuilder().cookieJar(CookieJar.NO_COOKIES).build())
                .newCall(b.build())
        val kind = classifyStream(req.target)
        tracker.register(kind, call)
        activeCall.set(call)
        if (disconnected.get()) call.cancel()
        var responseStarted = false
        // HLS の要求だけ、開始・応答・完了と所要時間をアプリ内ログへ残す (滞っている要求の特定用)
        val diagnosed =
            req.target.startsWith("/streamfiles/") || req.target.startsWith("/api/streams")
        val startedAt = System.nanoTime()
        val label = "${req.method} ${req.target}"
        fun elapsedMs() = (System.nanoTime() - startedAt) / 1_000_000
        var outcome = "ok"
        if (diagnosed) AppLog.d("hls", "begin $label")
        try {
            call.execute().use { response ->
                if (diagnosed) {
                    val level = if (response.code >= 400) AppLog.Level.WARN else AppLog.Level.DEBUG
                    AppLog.add(level, "hls", "header ${response.code} $label +${elapsedMs()}ms")
                }
                val location = response.header("Location")
                val destination = location?.let { target.resolve(it) }
                if (
                    response.code in 300..399 &&
                        destination != null &&
                        destination.host.endsWith(".cloudflareaccess.com", true)
                ) {
                    System.err.println("Gateway: Cloudflare Access authentication required")
                    AppLog.w("gateway", "auth required (Cloudflare Access redirect)")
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
                responseStarted = true
                out.write(
                    "HTTP/1.1 ${response.code} ${response.message.ifEmpty { "OK" }}\r\n"
                        .toByteArray()
                )
                // Content-Length は録画の直接再生 (ExoPlayer) がシークに必要とするため中継する。
                // OkHttp が透過的に展開した応答は Content-Length / Content-Encoding を落としているので、
                // 残っている Content-Length は本文の実サイズと一致する
                val forwardLength = response.header("Content-Encoding") == null
                for ((name, value) in response.headers) {
                    if (
                        name.equals("Set-Cookie", true) ||
                            name.lowercase(Locale.ROOT) in
                                setOf("connection", "transfer-encoding") ||
                            (name.equals("Content-Length", true) && !forwardLength)
                    )
                        continue
                    val v =
                        if (
                            name.equals("Location", true) &&
                                destination != null &&
                                sameOriginUrl(destination, original)
                        )
                            localLocation(destination)
                        else value
                    out.write("$name: $v\r\n".toByteArray(Charsets.ISO_8859_1))
                }
                out.write("Connection: close\r\n\r\n".toByteArray())
                out.flush()
                response.body?.byteStream()?.let { stream ->
                    val buf = ByteArray(TRANSFER_BUFFER_BYTES)
                    while (true) {
                        val n = stream.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                        tracker.count(kind, n)
                        out.flush()
                    }
                }
                out.flush()
                return
            }
        } catch (e: IOException) {
            outcome =
                if (disconnected.get()) "closed-by-client" else "error(${e.javaClass.simpleName})"
            call.cancel()
            // 応答を書き始める前に上流が失敗したら、黙って切断せず 502 を返す
            // (無応答で閉じると ExoPlayer 等は "unexpected end of stream" としか分からない)
            if (!responseStarted && !disconnected.get()) {
                reply(
                    out,
                    502,
                    "Bad Gateway",
                    "{\"gatewayError\":\"upstreamFailed\"}",
                    "application/json",
                )
                return
            }
            throw e
        } finally {
            tracker.unregister(call)
            if (diagnosed) {
                val level = if (outcome == "ok") AppLog.Level.DEBUG else AppLog.Level.WARN
                AppLog.add(level, "hls", "end $outcome $label total=${elapsedMs()}ms")
            }
        }
    }
}

internal fun Gateway.sameOriginUrl(a: HttpUrl, b: HttpUrl) =
    a.scheme == b.scheme && a.host == b.host && a.port == b.port

internal fun Gateway.localLocation(url: HttpUrl): String {
    val prefix = "/" + profile.subDirectory.trim('/')
    val p =
        url.encodedPath.let {
            if (prefix != "/" && (it == prefix || it.startsWith("$prefix/")))
                it.removePrefix(prefix).ifEmpty { "/" }
            else it
        }
    return "http://127.0.0.1:$port$p" + (url.encodedQuery?.let { "?$it" } ?: "")
}

internal fun Gateway.reply(
    out: OutputStream,
    code: Int,
    reason: String,
    body: String,
    type: String = "text/plain",
) {
    val bytes = body.toByteArray()
    out.write(
        "HTTP/1.1 $code $reason\r\nContent-Type: $type\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n"
            .toByteArray()
    )
    out.write(bytes)
    out.flush()
}

internal const val TRANSFER_BUFFER_BYTES = 8192
