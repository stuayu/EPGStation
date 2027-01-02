package io.github.stuayu.epgstation

import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.res.Configuration
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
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
    /** WebView の renderer が落ちた後の再起動で、ゲートウェイを閉じずに引き継ぐ。 */
    private var recovering = false
    /** renderer が落ちたが、前面に戻るまで再起動を保留している。 */
    private var renderGonePending = false
    /** 保留中の再起動で開き直す hash (引き継がない場合は null)。 */
    private var pendingRestoreHash: String? = null
    /** 前面にいるか (onResume から onPause まで)。 */
    private var resumed = false
    /** 直近に読み込まれた画面の hash。renderer が落ちた直後は WebView から取れないため保持する。 */
    private var lastHash: String? = null
    /** 再起動で引き継ぐ hash。Intent extra から読む。 */
    private var restoreHash: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        restoreHash = relaunchRestoreHash?.takeIf { WebViewRecovery.isRestorableHash(it) }
        relaunchRestoreHash = null
        lastHash = restoreHash
        AppEnvironmentLog.start(this)
        AppLog.i("app", "onCreate saved=${savedInstanceState != null}")
        registerPlugin(BackgroundAudioPlugin::class.java)
        registerPlugin(io.github.stuayu.epgstation.codec.CodecPlugin::class.java)
        registerPlugin(EpgsAppPlugin::class.java)
        registerPlugin(io.github.stuayu.epgstation.player.EpgsNativePlayerPlugin::class.java)
        registerPlugin(io.github.stuayu.epgstation.share.EpgsSharePlugin::class.java)
        super.onCreate(savedInstanceState)
    }

    override fun onStart() {
        super.onStart()
        AppLog.i("app", "onStart")
        BackgroundAudio.foreground(this)
    }

    override fun onResume() {
        super.onResume()
        AppLog.i("app", "onResume pip=$isInPictureInPictureMode")
        resumed = true
        if (renderGonePending) {
            renderGonePending = false
            relaunchAfterRendererGone(pendingRestoreHash)
        }
    }

    override fun onPause() {
        AppLog.i("app", "onPause pip=$isInPictureInPictureMode finishing=$isFinishing")
        resumed = false
        super.onPause()
    }

    override fun onStop() {
        super.onStop()
        AppLog.i("app", "onStop pip=$isInPictureInPictureMode")
        // PiP 中は映像を維持し、音声専用へは切り替えない (PiP を閉じたときの onStop だけ切り替える)
        if (PipPolicy.shouldSwitchToAudioOnStop(isInPictureInPictureMode)) {
            // 見えない映像の配信を保持し続けないよう、ネイティブの keep を止めてから音声専用へ切り替える
            val nativePlayer =
                bridge?.getPlugin("EpgsNativePlayer")?.instance
                    as? io.github.stuayu.epgstation.player.EpgsNativePlayerPlugin
            nativePlayer?.stopKeeper()
            // 一時停止してホームへ戻ったときは鳴らさない
            if (nativePlayer?.isPlaybackPaused() != true && !BackgroundAudio.webPlayerPaused) {
                gateway?.let { BackgroundAudio.background(this, it) }
            }
        }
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
        AppLog.i("app", "pip=$isInPictureInPictureMode")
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
            // renderer 復帰で作り直す場合は、閉じずに残したゲートウェイを引き継ぐ (ポート・秘密値・音声を保つ)。
            val retainedGateway = retained
            retained = null
            val reused = retainedGateway?.takeIf { it.profileId == record.id }
            retainedGateway?.takeIf { it.profileId != record.id }?.gateway?.close()
            val instance =
                reused?.gateway
                    ?: Gateway(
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
            if (reused == null) importStoredCookies(instance, record)
            instance.onFingerprint = { fingerprint -> saveFingerprint(record.id, fingerprint) }
            instance.onAuthRequired = { runOnUiThread { onAuthRequired(record.id) } }
            gateway = instance
            val port =
                if (reused != null) {
                    instance.port
                } else {
                    instance.start().also { started ->
                        if (started != record.port) {
                            store.update { list ->
                                list.updateProfile(record.id) { it.copy(port = started) }
                            }
                        }
                    }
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
                    override fun doUpdateVisitedHistory(
                        view: WebView,
                        url: String?,
                        isReload: Boolean,
                    ) {
                        super.doUpdateVisitedHistory(view, url, isReload)
                        if (url != null && url.startsWith(origin))
                            WebViewRecovery.hashOf(url)?.let { this@MainActivity.lastHash = it }
                    }

                    override fun onRenderProcessGone(
                        view: WebView,
                        detail: RenderProcessGoneDetail,
                    ): Boolean {
                        // Capacitor の既定処理 (リスナーへの通知) は残す。true を返すとアプリは落ちない。
                        super.onRenderProcessGone(view, detail)
                        val crashed =
                            Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && detail.didCrash()
                        onWebViewRendererGone(crashed)
                        return true
                    }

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
                // セッション Cookie にしない。接続先の切り替えでは、新しい画面の読み込み中に旧画面の WebView が破棄され、
                // そのときセッション Cookie が失われて、以降の要求がすべて 403 になった (エミュレータで再現)。
                // 値は起動ごとのランダムな秘密値なので、残っても使い回されない
                setCookie(
                    origin,
                    "epgs_gw=${instance.secret}; HttpOnly; SameSite=Strict; Path=/; Max-Age=$GATEWAY_COOKIE_MAX_AGE_SEC",
                )
                flush()
            }
            (bridge.getPlugin("EpgsNativePlayer")?.instance
                    as? io.github.stuayu.epgstation.player.EpgsNativePlayerPlugin)
                ?.attachGateway(port, instance.secret)
            // 同じ origin (ポート) で開き直し、落ちる前の画面 (hash) を復元する。
            bridge.webView.loadUrl(WebViewRecovery.buildRestoreUrl(origin, restoreHash))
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
                override fun onAvailable(network: Network) {
                    AppLog.i(
                        "net",
                        "available ${AppEnvironmentLog.currentNetwork(this@MainActivity)}",
                    )
                    scheduleReselect()
                }

                override fun onLost(network: Network) {
                    AppLog.w("net", "lost")
                    scheduleReselect()
                }

                override fun onCapabilitiesChanged(
                    network: Network,
                    capabilities: NetworkCapabilities,
                ) {
                    AppLog.d(
                        "net",
                        "capabilities ${AppEnvironmentLog.describeNetwork(capabilities)}",
                    )
                    scheduleReselect()
                }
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

    /**
     * WebView の renderer が落ちたときの処理。アプリ本体は落とさず、落ちた WebView は再利用できないため Activity
     * を作り直す。前面にいない間は再起動を保留し、前面に戻ったときに行う (バックグラウンド音声を 保つため、背景からは再起動しない)。
     *
     * @param didCrash クラッシュによる終了なら true。false はシステムによる強制終了 (OOM など)
     */
    private fun onWebViewRendererGone(didCrash: Boolean) {
        if (isFinishing || recovering) return
        val now = SystemClock.elapsedRealtime()
        val times = WebViewRecovery.pruneCrashTimes(renderGoneTimesMs, now)
        val keepHash = WebViewRecovery.shouldRestoreHash(times, now)
        renderGoneTimesMs = times + now
        AppLog.w("app", "WebView renderer gone: ${if (didCrash) "crash" else "killed by system"}")
        Log.w(
            "EPGS",
            "WebView renderer gone: ${if (didCrash) "crash" else "killed by system"}, " +
                "count=${renderGoneTimesMs.size}, restoreHash=$keepHash",
        )
        val hash = if (keepHash) lastHash else null
        if (resumed) {
            mainHandler.post { relaunchAfterRendererGone(hash) }
        } else {
            pendingRestoreHash = hash
            renderGonePending = true
        }
    }

    /**
     * 落ちた WebView を捨てて MainActivity を作り直す ([recreate])。ゲートウェイは閉じずに [retained] へ残し、 新しい Activity
     * が同じポート・秘密値で引き継ぐ。バックグラウンド音声の停止も行わない。
     *
     * launchMode は singleTask のため、CLEAR_TOP で起動し直すと既存の Activity へ onNewIntent で届くだけで 作り直されない。そのため
     * hash は Intent extra ではなくプロセス内の変数で次の Activity へ渡す。
     *
     * @param hash 開き直す hash。null なら トップから開く
     */
    private fun relaunchAfterRendererGone(hash: String?) {
        if (isFinishing || recovering) return
        recovering = true
        val gw = gateway
        val id = profileId
        if (gw != null && id != null) retained = RetainedGateway(gw, id)
        gateway = null
        relaunchRestoreHash = hash
        recreate()
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        AppLog.add(
            if (level >= TRIM_MEMORY_RUNNING_LOW) AppLog.Level.WARN else AppLog.Level.INFO,
            "app",
            "onTrimMemory level=$level",
        )
    }

    override fun onLowMemory() {
        super.onLowMemory()
        AppLog.e("app", "onLowMemory")
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        AppLog.i(
            "app",
            "configurationChanged orientation=${newConfig.orientation} " +
                "screen=${newConfig.screenWidthDp}x${newConfig.screenHeightDp}dp uiMode=${newConfig.uiMode} " +
                "fontScale=${newConfig.fontScale}",
        )
    }

    override fun onDestroy() {
        AppLog.i("app", "onDestroy finishing=$isFinishing recovering=$recovering")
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
        // renderer 復帰による作り直しでは、音声サービスとゲートウェイを止めない (次の Activity が引き継ぐ)
        if (!recovering) {
            BackgroundAudio.release(this)
            gateway?.close()
        }
        super.onDestroy()
    }

    /** renderer 復帰で作り直す間だけ残すゲートウェイ。 */
    private class RetainedGateway(val gateway: Gateway, val profileId: String)

    companion object {
        private const val GATEWAY_COOKIE_MAX_AGE_SEC = 7 * 24 * 60 * 60
        private const val RESELECT_DEBOUNCE_MS = 1000L
        private const val AUTH_PROMPT_INTERVAL_MS = 30_000L
        /** 作り直しの間だけ使うゲートウェイ。UI スレッドでだけ読み書きする。 */
        private var retained: RetainedGateway? = null
        /** 作り直した直後の Activity が開き直す hash。onCreate で読んで消す。 */
        private var relaunchRestoreHash: String? = null
        /** 直近の renderer 停止時刻 (経過時間ミリ秒)。 */
        private var renderGoneTimesMs: List<Long> = emptyList()
    }
}
