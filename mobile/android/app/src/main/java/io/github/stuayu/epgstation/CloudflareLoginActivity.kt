package io.github.stuayu.epgstation

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.util.Log
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast

/**
 * Cloudflare Access のブラウザログイン画面。Capacitor の bridge を持たない素の WebView で外部 URL を開き、 ページの読み込みごとに
 * `CF_Authorization` (と `CF_Binding`) が入ったかを確かめる。取得できたら接続先へ暗号化保存して終了する。
 *
 * 取得後は、この画面が作った Cookie (CF_Authorization / CF_Binding) を WebView から消す。 IdP (Google など) 側の Cookie
 * は消さない。Web UI の WebView へは Cookie を渡さず、ゲートウェイが上流へ付与する。
 */
class CloudflareLoginActivity : Activity() {
    private var webView: WebView? = null
    private var record: ServerProfileRecord? = null
    private var finished = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val id = intent.getStringExtra(EXTRA_PROFILE_ID)
        val found =
            try {
                ProfileStore(this).load().find(id)
            } catch (_: Exception) {
                null
            }
        if (found == null || !found.externalUrl.startsWith("https://", ignoreCase = true)) {
            Toast.makeText(this, "ログインできる接続先がありません", Toast.LENGTH_LONG).show()
            finish()
            return
        }
        record = found
        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        val view =
            WebView(this).apply {
                settings.javaScriptEnabled = true
                settings.domStorageEnabled = true
                webViewClient =
                    object : WebViewClient() {
                        override fun onPageFinished(view: WebView?, url: String?) {
                            captureCookies()
                        }
                    }
            }
        cookieManager.setAcceptThirdPartyCookies(view, true)
        webView = view
        val note =
            TextView(this).apply {
                text =
                    "Cloudflare Access にログインしてください。ログインが完了すると自動で戻ります。\n" +
                        "Google でログインする場合、この画面ではログインが拒否されることがあります。"
                textSize = 14f
                setPadding(dp(12), dp(8), dp(12), dp(8))
            }
        setContentView(
            LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                addView(note)
                addView(view, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
            }
        )
        view.loadUrl(found.externalUrl)
    }

    /** 読み込み完了ごとに呼ばれ、Cloudflare Access の Cookie が揃っていれば保存して終了する。 */
    private fun captureCookies() {
        if (finished) return
        val target = record ?: return
        val header = CookieManager.getInstance().getCookie(target.externalUrl)
        val cookies =
            CloudflareAccessCookies.select(CloudflareAccessCookies.fromCookieHeader(header))
        if (cookies.isEmpty()) return
        finished = true
        try {
            val store = ProfileStore(this)
            val base = store.load()
            val current = base.find(target.id) ?: throw IllegalStateException("profile is missing")
            store.save(base.upsert(current.copy(cfAccessCookies = cookies)))
            setResult(RESULT_OK)
        } catch (e: Exception) {
            // 例外の種類だけを記録する (Cookie の値は出さない)
            Log.e(TAG, "Failed to save Cloudflare Access cookies: ${e.javaClass.simpleName}")
            Toast.makeText(this, "ログイン情報を保存できませんでした", Toast.LENGTH_LONG).show()
            setResult(RESULT_CANCELED)
        } finally {
            clearCloudflareCookies(target.externalUrl)
        }
        finish()
    }

    /** この接続先の Cloudflare Access の Cookie を WebView から消す。 */
    private fun clearCloudflareCookies(url: String) {
        val cookieManager = CookieManager.getInstance()
        CloudflareAccessCookies.toExpireHeaders().forEach { cookieManager.setCookie(url, it) }
        cookieManager.flush()
    }

    override fun onDestroy() {
        webView?.destroy()
        webView = null
        super.onDestroy()
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    companion object {
        private const val EXTRA_PROFILE_ID = "profileId"
        private const val TAG = "EPGS"

        /**
         * ログイン画面を開く Intent。結果は [Activity.RESULT_OK] (保存済み) か [Activity.RESULT_CANCELED] で返る。
         *
         * @param context 起点の Context
         * @param profileId ログインする接続先の id
         * @return Intent
         */
        fun intent(context: Context, profileId: String): Intent =
            Intent(context, CloudflareLoginActivity::class.java)
                .putExtra(EXTRA_PROFILE_ID, profileId)
    }
}
