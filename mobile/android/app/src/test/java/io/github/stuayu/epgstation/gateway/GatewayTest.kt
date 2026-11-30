package io.github.stuayu.epgstation.gateway

import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okio.ByteString
import okio.ByteString.Companion.decodeHex
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

class GatewayTest {
    private lateinit var upstream: MockWebServer
    private lateinit var gateway: Gateway
    private var port = 0
    private val client =
        OkHttpClient.Builder().followRedirects(false).readTimeout(5, TimeUnit.SECONDS).build()

    @Before
    fun setup() {
        upstream = MockWebServer()
        upstream.start()
    }

    @After
    fun cleanup() {
        if (::gateway.isInitialized) gateway.close()
        upstream.shutdown()
    }

    private fun start(subdir: String = "", auth: List<AuthProvider> = emptyList()) {
        gateway =
            Gateway(
                ServerProfile("test", upstream.url("/").toString(), subdir, null, auth),
                { null },
            )
        port = gateway.start()
    }

    private fun request(path: String, secret: Boolean = true): Request.Builder {
        val builder = Request.Builder().url("http://127.0.0.1:$port$path")
        if (secret) builder.header("X-EPGS-Gateway-Secret", gateway.secret)
        return builder
    }

    private fun verifyPendingProbe(probeStatus: Int, expectedBody: String) {
        val lan = MockWebServer()
        val probeStarted = CountDownLatch(1)
        val releaseProbe = CountDownLatch(1)
        val started = CountDownLatch(1)
        val executor = Executors.newCachedThreadPool()
        lan.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (request.path == "/api/version") {
                        probeStarted.countDown()
                        releaseProbe.await(5, TimeUnit.SECONDS)
                        return MockResponse().setResponseCode(probeStatus)
                    }
                    return MockResponse().setBody("lan")
                }
            }
        lan.start()
        upstream.enqueue(MockResponse().setBody("external"))
        gateway =
            Gateway(
                ServerProfile(
                    "test",
                    upstream.url("/").toString(),
                    lanUrl = lan.url("/").toString(),
                ),
                { null },
            )
        try {
            executor.submit {
                port = gateway.start()
                started.countDown()
            }
            assertTrue("LAN probe did not start", probeStarted.await(3, TimeUnit.SECONDS))
            assertTrue(
                "start must return while the probe is running",
                started.await(1, TimeUnit.SECONDS),
            )
            val response =
                executor.submit<String> {
                    client.newCall(request("/api/items").build()).execute().use {
                        it.body!!.string()
                    }
                }
            assertNull(upstream.takeRequest(200, TimeUnit.MILLISECONDS))
            assertFalse(response.isDone)
            releaseProbe.countDown()
            assertEquals(expectedBody, response.get(3, TimeUnit.SECONDS))
            if (probeStatus == 200) {
                assertEquals("/api/version", lan.takeRequest(3, TimeUnit.SECONDS)!!.path)
                assertEquals("/api/items", lan.takeRequest(3, TimeUnit.SECONDS)!!.path)
                assertEquals(0, upstream.requestCount)
            } else {
                assertEquals("/api/items", upstream.takeRequest(3, TimeUnit.SECONDS)!!.path)
            }
        } finally {
            releaseProbe.countDown()
            executor.shutdownNow()
            lan.shutdown()
        }
    }

    @Test
    fun `LAN 確認中の要求は確認後に LAN へ転送される`() {
        verifyPendingProbe(200, "lan")
    }

    @Test
    fun `LAN 確認が失敗した要求は external へ転送される`() {
        verifyPendingProbe(503, "external")
    }

    @Test
    fun `subdirectory と query と Range が上流へ保持される`() {
        upstream.enqueue(MockResponse().setBody("slice").setResponseCode(206))
        start("/epg")
        client
            .newCall(
                request("/streamfiles/file.ts?token=a%2Bb&n=2")
                    .header("Range", "bytes=10-20")
                    .build()
            )
            .execute()
            .use {
                assertEquals(206, it.code)
                assertEquals("slice", it.body!!.string())
            }
        val received = upstream.takeRequest(3, TimeUnit.SECONDS)!!
        assertEquals("/epg/streamfiles/file.ts?token=a%2Bb&n=2", received.path)
        assertEquals("bytes=10-20", received.getHeader("Range"))
    }

    @Test
    fun `上流の Content-Length を中継し ExoPlayer が長さを知ってシークできるようにする`() {
        // 長さ不明の 200 応答は ExoPlayer がシーク不可として扱うため、録画の元ファイル再生が飛べなくなる
        upstream.enqueue(MockResponse().setBody("0123456789").setResponseCode(200))
        start()
        client.newCall(request("/api/videos/1").build()).execute().use {
            assertEquals(200, it.code)
            assertEquals("10", it.header("Content-Length"))
            assertEquals("0123456789", it.body!!.string())
        }
    }

    @Test
    fun `Range の 206 応答でも Content-Length と Content-Range を中継する`() {
        upstream.enqueue(
            MockResponse()
                .setBody("0123456789")
                .setResponseCode(206)
                .setHeader("Content-Range", "bytes 100-109/1000")
        )
        start()
        client
            .newCall(request("/api/videos/1").header("Range", "bytes=100-").build())
            .execute()
            .use {
                assertEquals(206, it.code)
                assertEquals("10", it.header("Content-Length"))
                assertEquals("bytes 100-109/1000", it.header("Content-Range"))
            }
    }

    @Test
    fun `Content-Encoding の付いた応答は Content-Length を中継しない (展開後の本文と食い違うため)`() {
        upstream.enqueue(
            MockResponse()
                .setBody("zzzz")
                .setHeader("Content-Encoding", "gzip")
                .setHeader("Content-Length", "4")
        )
        start()
        // Accept-Encoding を明示すると OkHttp は展開しないため、Content-Encoding が残る応答として扱える
        client
            .newCall(request("/api/x").header("Accept-Encoding", "identity").build())
            .execute()
            .use {
                assertEquals(200, it.code)
                assertNull(it.header("Content-Length"))
            }
    }

    @Test
    fun `subdirectory が無い場合はルートへ写像する`() {
        upstream.enqueue(MockResponse().setBody("ok"))
        start()
        client.newCall(request("/api/version").build()).execute().close()
        assertEquals("/api/version", upstream.takeRequest(3, TimeUnit.SECONDS)!!.path)
    }

    @Test
    fun `POST の本文とメソッドを転送する`() {
        upstream.enqueue(MockResponse().setBody("ok"))
        start()
        val payload = "{\"name\":\"test\"}"
        client
            .newCall(
                request("/api/items")
                    .post(payload.toRequestBody("application/json".toMediaType()))
                    .build()
            )
            .execute()
            .close()
        val received = upstream.takeRequest(3, TimeUnit.SECONDS)!!
        assertEquals("POST", received.method)
        assertEquals(payload, received.body.readUtf8())
    }

    @Test
    fun `Cookie の secret で静的ファイルを読み込める`() {
        gateway =
            Gateway(
                ServerProfile("test", upstream.url("/").toString(), "", null, emptyList()),
                { if (it == "index.html") "<html>ok</html>".byteInputStream() else null },
            )
        port = gateway.start()
        client
            .newCall(request("/", false).header("Cookie", "epgs_gw=${gateway.secret}").build())
            .execute()
            .use {
                assertEquals(200, it.code)
                assertTrue(it.header("Content-Type")!!.startsWith("text/html"))
                assertEquals("<html>ok</html>", it.body!!.string())
            }
        assertEquals(0, upstream.requestCount)
    }

    @Test
    fun `secret が無いか不一致の場合は 403`() {
        start()
        client.newCall(request("/api/version", false).build()).execute().use {
            assertEquals(403, it.code)
        }
        client
            .newCall(
                request("/api/version", false).header("X-EPGS-Gateway-Secret", "wrong").build()
            )
            .execute()
            .use { assertEquals(403, it.code) }
        assertEquals(0, upstream.requestCount)
    }

    @Test
    fun `上流 Cookie は WebView に漏れず次の要求に送られる`() {
        upstream.enqueue(
            MockResponse()
                .addHeader("Set-Cookie", "session=private; Path=/; HttpOnly")
                .setBody("first")
        )
        upstream.enqueue(MockResponse().setBody("second"))
        start()
        client.newCall(request("/api/login").build()).execute().use {
            assertNull(it.header("Set-Cookie"))
        }
        client.newCall(request("/api/session").build()).execute().close()
        upstream.takeRequest(3, TimeUnit.SECONDS)!!
        assertTrue(
            upstream
                .takeRequest(3, TimeUnit.SECONDS)!!
                .getHeader("Cookie")!!
                .contains("session=private")
        )
    }

    @Test
    fun `別 origin へのリダイレクト先には認証を渡さない`() {
        MockWebServer().use { other ->
            other.start()
            other.enqueue(MockResponse().setBody("ok"))
            upstream.enqueue(
                MockResponse().setResponseCode(302).addHeader("Location", other.url("/target"))
            )
            start(
                auth =
                    listOf(
                        BasicAuth("user", "password"),
                        CloudflareAccessServiceToken("id", "secret"),
                    )
            )
            client.newCall(request("/api/redirect").build()).execute().use {
                assertEquals(302, it.code)
                assertEquals(other.url("/target").toString(), it.header("Location"))
            }
            assertNull(other.takeRequest(500, TimeUnit.MILLISECONDS))
            assertNotNull(upstream.takeRequest(3, TimeUnit.SECONDS)!!.getHeader("Authorization"))
        }
    }

    @Test
    fun `別 origin の Location 原文を返しリダイレクト先へアクセスしない`() {
        MockWebServer().use { other ->
            other.start()
            val location = other.url("/target").toString() + "?token=a%2Bb&x=%2F"
            upstream.enqueue(MockResponse().setResponseCode(302).addHeader("Location", location))
            start()
            client.newCall(request("/redirect").build()).execute().use {
                assertEquals(302, it.code)
                assertEquals(location, it.header("Location"))
            }
            assertNull(other.takeRequest(500, TimeUnit.MILLISECONDS))
        }
    }

    @Test
    fun `Cloudflare Access ログインへのリダイレクトは 401 に変換する`() {
        upstream.enqueue(
            MockResponse()
                .setResponseCode(302)
                .addHeader("Location", "https://team.cloudflareaccess.com/login")
        )
        start()
        client.newCall(request("/api/version").build()).execute().use {
            assertEquals(401, it.code)
            assertEquals("{\"gatewayError\":\"authRequired\"}", it.body!!.string())
        }
    }

    @Test
    fun `上流 origin への Location はゲートウェイに書き換える`() {
        upstream.enqueue(
            MockResponse()
                .setResponseCode(302)
                .addHeader("Location", upstream.url("/epg/api/next?q=1"))
        )
        start("/epg")
        client.newCall(request("/api/redirect").build()).execute().use {
            assertEquals("http://127.0.0.1:$port/api/next?q=1", it.header("Location"))
        }
    }

    @Test
    fun `Authorization を複数の provider が設定する設定は拒否する`() {
        try {
            start(
                auth =
                    listOf(
                        BasicAuth("user", "password"),
                        CustomHeader("Authorization", "Bearer token"),
                    )
            )
            fail("Authorization の競合を拒否する必要がある")
        } catch (_: IllegalArgumentException) {}
    }

    @Test
    fun `遅い chunked 応答の先頭は全体の完了前に届く`() {
        upstream.enqueue(
            MockResponse().setChunkedBody("abcdefgh", 1).throttleBody(1, 250, TimeUnit.MILLISECONDS)
        )
        start()
        val began = System.nanoTime()
        client.newCall(request("/api/stream").build()).execute().use {
            val stream = it.body!!.byteStream()
            assertEquals('a'.code, stream.read())
            assertTrue(
                "先頭受信が全体送信完了より遅い",
                TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - began) < 1500,
            )
            assertEquals("bcdefgh", stream.readBytes().toString(Charsets.UTF_8))
        }
    }

    @Test
    fun `応答待ちのクライアント切断は上流接続を閉じる`() {
        ServerSocket(0).use { server ->
            server.soTimeout = 5000
            val requestReceived = CountDownLatch(1)
            val closed = CountDownLatch(1)
            val sawEof = AtomicBoolean(false)
            val worker =
                thread(isDaemon = true) {
                    try {
                        server.accept().use { socket ->
                            socket.soTimeout = 5000
                            val input = socket.getInputStream()
                            var headers = ""
                            while (!headers.endsWith("\r\n\r\n")) {
                                val byte = input.read()
                                if (byte < 0) return@use
                                headers += byte.toChar()
                            }
                            requestReceived.countDown()
                            sawEof.set(input.read() == -1)
                        }
                    } finally {
                        closed.countDown()
                    }
                }
            gateway =
                Gateway(ServerProfile("test", "http://127.0.0.1:${server.localPort}"), { null })
            port = gateway.start()
            Socket("127.0.0.1", port).use { socket ->
                socket
                    .getOutputStream()
                    .write(
                        "GET /api/wait HTTP/1.1\r\nHost: 127.0.0.1:$port\r\nX-EPGS-Gateway-Secret: ${gateway.secret}\r\n\r\n"
                            .toByteArray()
                    )
                socket.getOutputStream().flush()
                assertTrue(requestReceived.await(5, TimeUnit.SECONDS))
            }
            assertTrue("上流接続が閉じられなかった", closed.await(5, TimeUnit.SECONDS))
            assertTrue("上流接続で EOF を受信しなかった", sawEof.get())
            worker.join(1000)
        }
    }

    @Test
    fun `WebSocket の文字列とバイナリを双方向に中継する`() {
        val received = CountDownLatch(2)
        upstream.enqueue(
            MockResponse()
                .withWebSocketUpgrade(
                    object : WebSocketListener() {
                        override fun onMessage(webSocket: WebSocket, text: String) {
                            webSocket.send("echo:$text")
                        }

                        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                            webSocket.send(bytes)
                        }
                    }
                )
        )
        start()
        val ws =
            client.newWebSocket(
                request("/socket.io/?EIO=4&transport=websocket").build(),
                object : WebSocketListener() {
                    override fun onOpen(webSocket: WebSocket, response: okhttp3.Response) {
                        webSocket.send("hello")
                        webSocket.send("010203".decodeHex())
                    }

                    override fun onMessage(webSocket: WebSocket, text: String) {
                        if (text == "echo:hello") received.countDown()
                    }

                    override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                        if (bytes.hex() == "010203") received.countDown()
                    }
                },
            )
        try {
            assertTrue(received.await(5, TimeUnit.SECONDS))
        } finally {
            ws.cancel()
        }
        assertEquals(
            "/socket.io/?EIO=4&transport=websocket",
            upstream.takeRequest(3, TimeUnit.SECONDS)!!.path,
        )
    }

    /** 指定した応答を返す LAN 側のサーバ。versionStatus は要求ごとに評価する。 */
    private fun lanServer(versionStatus: () -> Int = { 200 }, channels: String? = null) =
        MockWebServer().also { lan ->
            lan.dispatcher =
                object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest): MockResponse =
                        when (request.path) {
                            "/api/version" -> MockResponse().setResponseCode(versionStatus())
                            "/api/channels" ->
                                if (channels == null) MockResponse().setResponseCode(404)
                                else MockResponse().setBody(channels)
                            else -> MockResponse().setBody("lan")
                        }
                }
            lan.start()
        }

    private fun startGateway(profile: ServerProfile, configure: (Gateway) -> Unit = {}) {
        gateway = Gateway(profile, { null }).also(configure)
        port = gateway.start()
    }

    @Test
    fun `指紋が一致する LAN だけを採用する`() {
        lanServer(channels = """[{"id":2},{"id":1}]""").use { lan ->
            upstream.enqueue(MockResponse().setBody("external"))
            startGateway(
                ServerProfile(
                    "test",
                    upstream.url("/").toString(),
                    lanUrl = lan.url("/").toString(),
                    expectedFingerprint = serverFingerprint("""[{"id":1},{"id":2}]"""),
                )
            )
            client.newCall(request("/api/items").build()).execute().use {
                assertEquals("lan", it.body!!.string())
            }
            assertEquals(0, upstream.requestCount)
        }
    }

    @Test
    fun `指紋が一致しない LAN は採用せず external へ転送する`() {
        lanServer(channels = """[{"id":1}]""").use { lan ->
            upstream.enqueue(MockResponse().setBody("external"))
            startGateway(
                ServerProfile(
                    "test",
                    upstream.url("/").toString(),
                    lanUrl = lan.url("/").toString(),
                    expectedFingerprint = serverFingerprint("""[{"id":9}]"""),
                )
            )
            client.newCall(request("/api/items").build()).execute().use {
                assertEquals("external", it.body!!.string())
            }
            assertEquals("/api/items", upstream.takeRequest(3, TimeUnit.SECONDS)!!.path)
        }
    }

    @Test
    fun `reselectUpstream で LAN 復帰後に LAN へ切り替わる`() {
        val lanVersion = AtomicInteger(503)
        lanServer(versionStatus = { lanVersion.get() }).use { lan ->
            upstream.enqueue(MockResponse().setBody("external"))
            startGateway(
                ServerProfile(
                    "test",
                    upstream.url("/").toString(),
                    lanUrl = lan.url("/").toString(),
                )
            )
            client.newCall(request("/api/before").build()).execute().use {
                assertEquals("external", it.body!!.string())
            }
            lanVersion.set(200)
            gateway.reselectUpstream()
            client.newCall(request("/api/after").build()).execute().use {
                assertEquals("lan", it.body!!.string())
            }
            assertEquals("/api/before", upstream.takeRequest(3, TimeUnit.SECONDS)!!.path)
            assertEquals(1, upstream.requestCount)
        }
    }

    @Test
    fun `importCookies した Cookie は次の上流要求に付く`() {
        upstream.enqueue(MockResponse().setBody("ok"))
        start()
        gateway.importCookies(
            upstream.url("/").toString(),
            listOf("CF_Authorization=token123; Path=/; HttpOnly"),
        )
        client.newCall(request("/api/items").build()).execute().close()
        val received = upstream.takeRequest(3, TimeUnit.SECONDS)!!
        assertTrue(received.getHeader("Cookie")!!.contains("CF_Authorization=token123"))
    }

    @Test
    fun `Cloudflare Access のリダイレクトで onAuthRequired を呼ぶ`() {
        upstream.enqueue(
            MockResponse()
                .setResponseCode(302)
                .addHeader("Location", "https://team.cloudflareaccess.com/login")
        )
        val called = CountDownLatch(1)
        val calls = AtomicInteger()
        startGateway(ServerProfile("test", upstream.url("/").toString())) {
            it.onAuthRequired = {
                calls.incrementAndGet()
                called.countDown()
            }
        }
        client.newCall(request("/api/version").build()).execute().use { assertEquals(401, it.code) }
        assertTrue("onAuthRequired が呼ばれなかった", called.await(3, TimeUnit.SECONDS))
        assertEquals(1, calls.get())
    }

    @Test
    fun `接続先確定後に上流のサーバ指紋を通知する`() {
        upstream.enqueue(MockResponse().setBody("""[{"id":5},{"id":4}]"""))
        val notified = LinkedBlockingQueue<String>()
        startGateway(ServerProfile("test", upstream.url("/").toString())) {
            it.onFingerprint = { fp -> notified.add(fp) }
        }
        assertEquals(
            serverFingerprint("""[{"id":4},{"id":5}]"""),
            notified.poll(3, TimeUnit.SECONDS),
        )
        assertEquals("/api/channels", upstream.takeRequest(3, TimeUnit.SECONDS)!!.path)
    }
}
