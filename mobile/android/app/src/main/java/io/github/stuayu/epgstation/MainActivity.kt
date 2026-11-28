package io.github.stuayu.epgstation

import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Bundle
import android.util.Log
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.widget.TextView
import com.getcapacitor.BridgeActivity
import com.getcapacitor.BridgeWebViewClient
import com.getcapacitor.CapConfig
import io.github.stuayu.epgstation.gateway.AuthProvider
import io.github.stuayu.epgstation.gateway.BasicAuth
import io.github.stuayu.epgstation.gateway.CloudflareAccessServiceToken
import io.github.stuayu.epgstation.gateway.Gateway
import io.github.stuayu.epgstation.gateway.ServerProfile

class MainActivity : BridgeActivity() {
    private var gateway: Gateway? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(BackgroundAudioPlugin::class.java)
        super.onCreate(savedInstanceState)
    }

    override fun onStart() {
        super.onStart()
        BackgroundAudio.foreground(this)
    }

    override fun onStop() {
        super.onStop()
        gateway?.let { BackgroundAudio.background(this, it) }
    }

    override fun load() {
        try {
            val store = ProfileStore(this)
            val saved = requireNotNull(store.load())
            val auth = mutableListOf<AuthProvider>()
            if (saved.optString("cfId").isNotEmpty())
                auth.add(
                    CloudflareAccessServiceToken(
                        saved.getString("cfId"),
                        saved.getString("cfSecret"),
                    )
                )
            if (saved.optString("username").isNotEmpty())
                auth.add(BasicAuth(saved.getString("username"), saved.getString("password")))
            val profile =
                ServerProfile(
                    "default",
                    saved.getString("externalUrl"),
                    saved.optString("subDirectory"),
                    saved.optString("lanUrl").ifEmpty { null },
                    auth,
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
                    store.getPort(),
                )
            gateway = instance
            val port = instance.start()
            store.setPort(port)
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
            bridge.webView.loadUrl(origin)
        } catch (e: Exception) {
            Log.e("EPGS", "Gateway startup failed: ${e.javaClass.simpleName}")
            gateway?.close()
            gateway = null
            showError()
        }
    }

    private fun showError() {
        setContentView(TextView(this).apply { text = "ゲートウェイを起動できませんでした。" })
    }

    override fun onDestroy() {
        BackgroundAudio.release(this)
        gateway?.close()
        super.onDestroy()
    }
}
