package io.github.stuayu.epgstation.gateway

import java.io.*
import java.net.*
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import okhttp3.*

/** A single-profile loopback HTTP gateway. Close it when the hosting activity ends. */
class Gateway(
    internal val profile: ServerProfile,
    internal val assets: (String) -> InputStream?,
    private val preferredPort: Int = 0,
) : Closeable {
    /** WebView からの要求を認証するランダムな秘密値。 */
    val secret: String =
        ByteArray(SECRET_BYTES)
            .also { SecureRandom().nextBytes(it) }
            .joinToString("") { "%02x".format(it) }
    internal val tracker = StreamTracker()

    fun disconnectVideoStreams() = tracker.disconnectVideo()

    fun streamStats(): Triple<Long, Long, Long> = tracker.snapshot()

    internal val pool = Executors.newCachedThreadPool()
    private var server: ServerSocket? = null
    internal val jar = GatewayCookieJar()
    internal val client =
        OkHttpClient.Builder()
            .cookieJar(jar)
            .followRedirects(false)
            .followSslRedirects(false)
            // 上流がアイドル切断した keep-alive 接続を再利用したときの失敗を自動で再試行する
            // (本文付き要求は RequestBody.isOneShot で再送対象外)
            .retryOnConnectionFailure(true)
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .build()
    @Volatile private var upstream = profile.externalUrl
    private val upstreamReady = CountDownLatch(1)
    /** 起動中のループバックポート。未起動時は 0。 */
    val port: Int
        get() = server?.localPort ?: 0

    /** リスナーを開始し、実際に使用したポートを返す。 */
    fun start(): Int {
        require(server == null)
        val socket = ServerSocket()
        try {
            socket.bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), preferredPort))
        } catch (e: BindException) {
            socket.close()
            return bindFallback().also { startUpstreamSelection() }
        }
        server = socket
        accept(socket)
        startUpstreamSelection()
        return socket.localPort
    }

    private fun bindFallback(): Int {
        val s = ServerSocket()
        s.bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0))
        server = s
        accept(s)
        return s.localPort
    }

    private fun startUpstreamSelection() {
        pool.execute {
            try {
                upstream = chooseUpstream()
            } finally {
                upstreamReady.countDown()
            }
        }
    }

    private fun awaitUpstream(): String =
        if (upstreamReady.await(UPSTREAM_WAIT_TIMEOUT_MS, TimeUnit.MILLISECONDS)) upstream
        else profile.externalUrl

    private fun chooseUpstream(): String {
        val lan = profile.lanUrl?.takeIf { it.isNotBlank() } ?: return profile.externalUrl
        return try {
            val h = authHeaders()
            val b = Request.Builder().url(mapUrl(lan, "/api/version"))
            h.forEach { (k, v) -> b.header(k, v) }
            val probe =
                client
                    .newBuilder()
                    .callTimeout(LAN_PROBE_TIMEOUT_MS, TimeUnit.MILLISECONDS)
                    .connectTimeout(LAN_PROBE_TIMEOUT_MS, TimeUnit.MILLISECONDS)
                    .build()
            probe.newCall(b.get().build()).execute().use {
                if (it.isSuccessful) lan else profile.externalUrl
            }
        } catch (_: Exception) {
            profile.externalUrl
        }
    }

    private fun accept(s: ServerSocket) {
        pool.execute {
            while (!s.isClosed) {
                try {
                    val c = s.accept()
                    pool.execute { handle(c) }
                } catch (_: IOException) {
                    break
                }
            }
        }
    }

    override fun close() {
        server?.close()
        server = null
        pool.shutdownNow()
        client.dispatcher.cancelAll()
    }

    internal fun mapUrl(base: String, target: String): String =
        base.trimEnd('/') +
            "/" +
            profile.subDirectory.trim('/').let { if (it.isEmpty()) "" else "$it/" } +
            target.removePrefix("/")

    internal fun authHeaders(): MutableMap<String, String> =
        linkedMapOf<String, String>().also { h -> profile.authProviders.forEach { it.apply(h) } }

    private fun handle(socket: Socket) {
        socket.use { s ->
            try {
                s.soTimeout = REQUEST_TIMEOUT_MS
                val input = BufferedInputStream(s.getInputStream())
                val out = BufferedOutputStream(s.getOutputStream())
                val req =
                    try {
                        readRequestHead(input)
                    } catch (_: InvalidRequestLine) {
                        reply(out, 400, "Bad Request", "")
                        return
                    } ?: return
                val headers = req.headers
                val supplied =
                    headers.firstOrNull { it.first.equals("X-EPGS-Gateway-Secret", true) }?.second
                val cookie =
                    headers
                        .filter { it.first.equals("Cookie", true) }
                        .flatMap { it.second.split(';') }
                        .map { it.trim().split('=', limit = 2) }
                        .firstOrNull { it.size == 2 && it[0] == "epgs_gw" }
                        ?.get(1)
                if (!equalSecret(supplied) && !equalSecret(cookie)) {
                    reply(out, 403, "Forbidden", "")
                    return
                }
                if (
                    headers.any {
                        it.first.equals("Upgrade", true) && it.second.equals("websocket", true)
                    }
                ) {
                    websocket(s, input, out, req, awaitUpstream())
                    return
                }
                if (serveStaticAsset(out, req)) return
                s.soTimeout = 0
                proxy(input, out, req, awaitUpstream())
            } catch (e: Exception) {
                // 切断・不正な要求は接続単位で閉じる。原因を追えるよう例外の種類だけ記録する
                // (メッセージには URL やヘッダー値が含まれ得るので出さない)
                System.err.println("EPGS gateway: connection closed by ${e.javaClass.simpleName}")
            }
        }
    }

    private fun equalSecret(value: String?): Boolean =
        value != null &&
            MessageDigest.isEqual(
                secret.toByteArray(Charsets.UTF_8),
                value.toByteArray(Charsets.UTF_8),
            )
}

private const val SECRET_BYTES = 32
private const val LAN_PROBE_TIMEOUT_MS = 1500L
private const val UPSTREAM_WAIT_TIMEOUT_MS = 2000L
private const val REQUEST_TIMEOUT_MS = 30000
