package io.github.stuayu.epgstation

import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.res.Configuration
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import com.getcapacitor.BridgeActivity
import com.getcapacitor.BridgeWebViewClient
import com.getcapacitor.CapConfig
import io.github.stuayu.epgstation.gateway.AuthProvider
import io.github.stuayu.epgstation.gateway.BasicAuth
import io.github.stuayu.epgstation.gateway.CloudflareAccessServiceToken
import io.github.stuayu.epgstation.gateway.Gateway
import io.github.stuayu.epgstation.gateway.ServerProfile

/** 選択中の接続先でゲートウェイを起動し、WebView で Web UI を表示する。 */
class MainActivity : BridgeActivity() {
    private var gateway: Gateway? = null
    /** 起動中の接続先 id。認証のやり直しで保存内容を読むときに使う。 */
    private var profileId: String? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private val reselectUpstream = Runnable { gateway?.reselectUpstream() }
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    /** 直近の再ログイン案内の時刻。UI スレッドでだけ読み書きする。 */
    private var lastAuthPromptMs: Long? = null
    private val cloudflareLoginLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            if (result.resultCode == RESULT_OK) onCloudflareLoginFinished()
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(BackgroundAudioPlugin::class.java)
        registerPlugin(io.github.stuayu.epgstation.codec.CodecPlugin::class.java)
        registerPlugin(EpgsAppPlugin::class.java)
        registerPlugin(io.github.stuayu.epgstation.player.EpgsNativePlayerPlugin::class.java)
        super.onCreate(savedInstanceState)
    }

    override fun onStart() {
        super.onStart()
        BackgroundAudio.foreground(this)
    }

    override fun onStop() {
        super.onStop()
        // PiP 中は映像を維持し、音声専用へは切り替えない (PiP を閉じたときの onStop だけ切り替える)
        if (PipPolicy.shouldSwitchToAudioOnStop(isInPictureInPictureMode))
            gateway?.let { BackgroundAudio.background(this, it) }
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        PipController.enterIfPreferred(this)
    }

    /**
     * PiP の出入りを Web UI へ送る。映像だけを全面に出す表示は Web UI 側が決める。 EpgsApp プラグインが読み込まれていない間は送らない
     * (視聴画面を開く前は受け手がいない)。
     */
    override fun onPictureInPictureModeChanged(
        isInPictureInPictureMode: Boolean,
        newConfig: Configuration,
    ) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        (bridge?.getPlugin("EpgsApp")?.instance as? EpgsAppPlugin)?.emitPictureInPicture(
            isInPictureInPictureMode
        )
    }

    override fun load() {
        try {
            val store = ProfileStore(this)
            val record = requireNotNull(store.load().selected()) { "接続先が選択されていません" }
            val profile =
                ServerProfile(
                    id = record.id,
                    externalUrl = record.externalUrl,
                    subDirectory = record.subDirectory,
                    lanUrl = record.lanUrl.ifEmpty { null },
                    authProviders = authProviders(record),
                    expectedFingerprint = record.fingerprint.ifEmpty { null },
                )
            val instance =
                Gateway(
                    profile,
                    { path ->
                        try {
                            assets.open("public/$path")
                        } catch (_: Exception) {
                            null
                        }
                    },
                    record.port,
                )
            profileId = record.id
            importStoredCookies(instance, record)
            instance.onFingerprint = { fingerprint -> saveFingerprint(record.id, fingerprint) }
            instance.onAuthRequired = { runOnUiThread { onAuthRequired(record.id) } }
            gateway = instance
            val port = instance.start()
            if (port != record.port) {
                store.update { list -> list.updateProfile(record.id) { it.copy(port = port) } }
            }
            registerNetworkCallback()
            val origin = "http://127.0.0.1:$port"
            config =
                CapConfig.Builder(this)
                    .setServerUrl(origin)
                    .setResolveServiceWorkerRequests(false)
                    .create()
            super.load()
            bridge.webView.stopLoading()
            bridge.setWebViewClient(
                object : BridgeWebViewClient(bridge) {
                    override fun shouldInterceptRequest(
                        view: WebView,
                        request: WebResourceRequest,
                    ): WebResourceResponse? {
                        // Capacitor uses this path to inject its bridge on
                        // older WebViews.
                        val url = request.url
                        if (
                            request.isForMainFrame &&
                                request.method == "GET" &&
                                url.scheme == "http" &&
                                url.host == "127.0.0.1" &&
                                url.port == port &&
                                (url.path == "/" || url.path == "/index.html")
                        ) {
                            return super.shouldInterceptRequest(view, request)
                        }
                        return null
                    }

                    override fun shouldOverrideUrlLoading(
                        view: WebView,
                        request: WebResourceRequest,
                    ): Boolean {
                        val url = request.url
                        if (url.scheme == "http" && url.host == "127.0.0.1" && url.port == port)
                            return false
                        if (url.scheme == "http" || url.scheme == "https") {
                            try {
                                startActivity(
                                    Intent(Intent.ACTION_VIEW, url)
                                        .addCategory(Intent.CATEGORY_BROWSABLE)
                                )
                            } catch (_: ActivityNotFoundException) {
                                Log.w("EPGS", "No browser available to open external URL")
                            }
                        }
                        return true
                    }
                }
            )
            // secret Cookie は bridge が WebView を作った後に注入する。WebView 初期化前に setCookie すると
            // getCookie() では見えるのに実際の要求には付かない (API 36 エミュレータで実測: 初回要求が 403)。
            CookieManager.getInstance().apply {
                setCookie(origin, "epgs_gw=${instance.secret}; HttpOnly; SameSite=Strict; Path=/")
                flush()
            }
            (bridge.getPlugin("EpgsNativePlayer")?.instance
                    as? io.github.stuayu.epgstation.player.EpgsNativePlayerPlugin)
                ?.attachGateway(port, instance.secret)
            bridge.webView.loadUrl(origin)
        } catch (e: Exception) {
            Log.e("EPGS", "Gateway startup failed: ${e.javaClass.simpleName}")
            gateway?.close()
            gateway = null
            showError()
        }
    }

    private fun authProviders(record: ServerProfileRecord): List<AuthProvider> {
        val auth = mutableListOf<AuthProvider>()
        if (record.cfId.isNotEmpty())
            auth.add(CloudflareAccessServiceToken(record.cfId, record.cfSecret))
        if (record.username.isNotEmpty()) auth.add(BasicAuth(record.username, record.password))
        return auth
    }

    /** 保存済みの Cloudflare Access Cookie をゲートウェイの上流 jar へ入れる (WebView へは渡さない)。 */
    private fun importStoredCookies(instance: Gateway, record: ServerProfileRecord) {
        val headers =
            CloudflareAccessCookies.toSetCookieHeaders(
                record.cfAccessCookies,
                hostOfUrl(record.externalUrl).orEmpty(),
            )
        if (headers.isEmpty()) return
        try {
            instance.importCookies(record.externalUrl, headers)
        } catch (_: IllegalArgumentException) {
            Log.w("EPGS", "Stored Cloudflare Access cookies could not be imported")
        }
    }

    /** 接続先の指紋が未保存なら保存する。保存済みの値は上書きしない。 */
    private fun saveFingerprint(id: String, fingerprint: String) {
        try {
            ProfileStore(this).update { list ->
                val record = list.find(id)
                if (record == null || record.fingerprint.isNotEmpty()) list
                else list.upsert(record.copy(fingerprint = fingerprint))
            }
        } catch (_: Exception) {
            Log.w("EPGS", "Server fingerprint could not be saved")
        }
    }

    /** 再ログインの案内。同じ案内は [AUTH_PROMPT_INTERVAL_MS] の間は出さない。UI スレッドで呼ぶ。 */
    private fun onAuthRequired(id: String) {
        if (isFinishing) return
        val now = SystemClock.elapsedRealtime()
        val last = lastAuthPromptMs
        if (last != null && now - last < AUTH_PROMPT_INTERVAL_MS) return
        lastAuthPromptMs = now
        AlertDialog.Builder(this)
            .setTitle("Cloudflare Access の再ログインが必要です")
            .setMessage("ログイン画面を開いて認証し直してください。")
            .setPositiveButton("ログイン") { _, _ ->
                cloudflareLoginLauncher.launch(CloudflareLoginActivity.intent(this, id))
            }
            .setNegativeButton("後で", null)
            .show()
    }

    /** ログイン画面で Cookie が保存されたら、ゲートウェイへ取り込んで Web UI を読み直す。 */
    private fun onCloudflareLoginFinished() {
        val id = profileId ?: return
        val record =
            try {
                ProfileStore(this).load().find(id)
            } catch (_: Exception) {
                null
            } ?: return
        importStoredCookies(gateway ?: return, record)
        bridge.webView.reload()
    }

    /** 既定のネットワークの変化を受け、上流 (LAN / 外部) を選び直す。連続した変化は 1 秒にまとめる。 */
    private fun registerNetworkCallback() {
        val manager = getSystemService(ConnectivityManager::class.java) ?: return
        val callback =
            object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) = scheduleReselect()

                override fun onLost(network: Network) = scheduleReselect()

                override fun onCapabilitiesChanged(
                    network: Network,
                    capabilities: NetworkCapabilities,
                ) = scheduleReselect()
            }
        try {
            manager.registerDefaultNetworkCallback(callback)
            networkCallback = callback
        } catch (e: SecurityException) {
            Log.w("EPGS", "Network change callback is unavailable: ${e.javaClass.simpleName}")
        }
    }

    private fun scheduleReselect() {
        mainHandler.removeCallbacks(reselectUpstream)
        mainHandler.postDelayed(reselectUpstream, RESELECT_DEBOUNCE_MS)
    }

    private fun showError() {
        setContentView(TextView(this).apply { text = "ゲートウェイを起動できませんでした。" })
    }

    override fun onDestroy() {
        networkCallback?.let { callback ->
            getSystemService(ConnectivityManager::class.java)?.let {
                try {
                    it.unregisterNetworkCallback(callback)
                } catch (_: IllegalArgumentException) {
                    // 登録されていなければ解除は不要
                }
            }
        }
        networkCallback = null
        mainHandler.removeCallbacks(reselectUpstream)
        BackgroundAudio.release(this)
        gateway?.close()
        super.onDestroy()
    }

    companion object {
        private const val RESELECT_DEBOUNCE_MS = 1000L
        private const val AUTH_PROMPT_INTERVAL_MS = 30_000L
    }
}
