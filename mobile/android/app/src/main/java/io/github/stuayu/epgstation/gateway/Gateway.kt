package io.github.stuayu.epgstation.gateway

import io.github.stuayu.epgstation.AppLog
import java.io.*
import java.net.*
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl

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
    @Volatile private var upstreamReady = CountDownLatch(1)
    /** 上流選択の世代。古い確認結果で新しい選択を上書きしないために使う。 */
    private val selectionGeneration = AtomicInteger()

    /**
     * 認証用 WebView で得た Cookie を上流の jar へ入れる。 WebView へは渡さず、以後の上流要求へネイティブ側から付与される。
     *
     * @param url Cookie を発行した上流の URL (ドメイン・パスの照合に使う)
     * @param setCookieHeaders `Set-Cookie` ヘッダーの値の並び
     * @throws IllegalArgumentException url が不正な場合
     */
    fun importCookies(url: String, setCookieHeaders: List<String>) {
        val target = url.toHttpUrl()
        jar.saveFromResponse(target, setCookieHeaders.mapNotNull { Cookie.parse(target, it) })
    }

    /**
     * CF Access のログインへのリダイレクトを検出したときに呼ばれる。 呼び出しはゲートウェイの接続処理スレッドで行われ、同時に複数回呼ばれ得る。 UI
     * スレッドへの振り分けは呼び出し側で行う。
     */
    @Volatile var onAuthRequired: (() -> Unit)? = null

    /** 接続先を確定した後、その上流から算出したサーバ指紋を通知する。 初回登録で保存する用途を想定する。通知は接続処理とは別のスレッドで行われ、取得失敗時は呼ばれない。 */
    @Volatile var onFingerprint: ((String) -> Unit)? = null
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

    /** LAN 疎通の確認をやり直して上流を選び直す (ネットワークの変化時に呼ぶ)。 確認中に来た要求は確認完了まで最大 2 秒待つ。起動前・停止後は何もしない。 */
    fun reselectUpstream() {
        if (server == null) return
        startUpstreamSelection()
    }

    private fun startUpstreamSelection() {
        val generation = selectionGeneration.incrementAndGet()
        val ready = CountDownLatch(1)
        upstreamReady = ready
        pool.execute {
            val chosen =
                try {
                    chooseUpstream().also {
                        if (selectionGeneration.get() == generation) upstream = it
                        AppLog.i(
                            "gateway",
                            "upstream selected=${if (it == profile.externalUrl) "external" else "lan"}",
                        )
                    }
                } finally {
                    ready.countDown()
                }
            if (selectionGeneration.get() == generation) notifyFingerprint(chosen)
        }
    }

    private fun awaitUpstream(): String {
        upstreamReady.await(UPSTREAM_WAIT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
        return upstream
    }

    private fun chooseUpstream(): String {
        val lan = profile.lanUrl?.takeIf { it.isNotBlank() } ?: return profile.externalUrl
        return if (probeLan(lan)) lan else profile.externalUrl
    }

    /** LAN が応答し、指紋の指定があれば一致するときだけ true を返す。 */
    private fun probeLan(lan: String): Boolean {
        return try {
            val probe =
                client
                    .newBuilder()
                    .callTimeout(LAN_PROBE_TIMEOUT_MS, TimeUnit.MILLISECONDS)
                    .connectTimeout(LAN_PROBE_TIMEOUT_MS, TimeUnit.MILLISECONDS)
                    .build()
            fetchText(probe, lan, "/api/version")
            val expected = profile.expectedFingerprint ?: return true
            serverFingerprint(fetchText(probe, lan, "/api/channels")) == expected
        } catch (_: Exception) {
            false
        }
    }

    /** 選んだ上流の指紋を取得して [onFingerprint] へ渡す。取得失敗は無視する。 */
    private fun notifyFingerprint(chosen: String) {
        val callback = onFingerprint ?: return
        val fingerprint =
            try {
                serverFingerprint(
                    fetchText(client, chosen, "/api/channels", FINGERPRINT_TIMEOUT_MS)
                )
            } catch (_: Exception) {
                return
            }
        callback(fingerprint)
    }

    /** 認証ヘッダー付きで GET し、成功時の本文を返す。失敗時は [IOException] を投げる。 */
    private fun fetchText(
        base: OkHttpClient,
        upstreamBase: String,
        target: String,
        timeoutMs: Long = LAN_PROBE_TIMEOUT_MS,
    ): String {
        val b = Request.Builder().url(mapUrl(upstreamBase, target))
        authHeaders().forEach { (k, v) -> b.header(k, v) }
        val c =
            base
                .newBuilder()
                .callTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .connectTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .build()
        return c.newCall(b.get().build()).execute().use {
            if (!it.isSuccessful) throw IOException("HTTP ${it.code}")
            it.body?.string() ?: throw IOException("Empty body")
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
                AppLog.d("gateway", "connection closed by ${e.javaClass.simpleName}")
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
private const val FINGERPRINT_TIMEOUT_MS = 10000L
private const val UPSTREAM_WAIT_TIMEOUT_MS = 2000L
private const val REQUEST_TIMEOUT_MS = 30000
