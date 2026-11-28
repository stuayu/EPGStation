package io.github.stuayu.epgstation

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.text.InputType
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import java.util.UUID

/** 接続先の追加・編集画面。 */
class ProfileEditActivity : Activity() {
    private lateinit var store: ProfileStore
    private var existing: ServerProfileRecord? = null
    private lateinit var name: EditText
    private lateinit var url: EditText
    private lateinit var subdir: EditText
    private lateinit var lan: EditText
    private lateinit var cfId: EditText
    private lateinit var cfSecret: EditText
    private lateinit var username: EditText
    private lateinit var password: EditText
    private lateinit var cfStatus: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = ProfileStore(this)
        existing = intent.getStringExtra(EXTRA_PROFILE_ID)?.let { loadOrEmpty().find(it) }
        title = if (existing == null) "接続先を追加" else "接続先を編集"
        val body =
            LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                val p = dp(16)
                setPadding(p, p, p, p)
            }
        name = addField(body, "表示名 (任意)")
        url = addField(body, "外部 URL (https://...)")
        subdir = addField(body, "サブディレクトリ (任意)")
        lan = addField(body, "LAN URL (任意)")
        cfId = addField(body, "CF Access Client ID (任意)")
        cfSecret = addField(body, "CF Access Client Secret (任意)", secret = true)
        username = addField(body, "Basic 認証ユーザー名 (任意)")
        password = addField(body, "Basic 認証パスワード (任意)", secret = true)
        cfStatus = TextView(this).apply { textSize = 14f }
        body.addView(cfStatus)
        body.addView(
            Button(this).apply {
                text = "Cloudflare Access にログイン"
                setOnClickListener { loginClicked() }
            }
        )
        body.addView(
            TextView(this).apply {
                text =
                    "注意: Google を ID プロバイダーにしている場合、アプリ内の画面では Google がログインを拒否することがあります。その場合この方法では取得できません。"
                textSize = 13f
            }
        )
        body.addView(
            Button(this).apply {
                text = "保存して接続"
                setOnClickListener { saveClicked() }
            }
        )
        existing?.let { fillFrom(it) }
        setContentView(ScrollView(this).apply { addView(body) })
    }

    override fun onResume() {
        super.onResume()
        refreshCfStatus()
    }

    private fun fillFrom(record: ServerProfileRecord) {
        name.setText(record.name)
        url.setText(record.externalUrl)
        subdir.setText(record.subDirectory)
        lan.setText(record.lanUrl)
        cfId.setText(record.cfId)
        cfSecret.setText(record.cfSecret)
        username.setText(record.username)
        password.setText(record.password)
    }

    private fun refreshCfStatus() {
        val id = existing?.id
        val loggedIn =
            id != null &&
                loadOrEmpty()
                    .find(id)
                    ?.cfAccessCookies
                    ?.containsKey(CloudflareAccessCookies.AUTHORIZATION) == true
        cfStatus.text =
            when {
                id == null -> "Cloudflare Access: 保存後にログインできます"
                loggedIn -> "Cloudflare Access: ログイン済み (Cookie を端末に保存しています)"
                else -> "Cloudflare Access: 未ログイン"
            }
    }

    private fun saveClicked() {
        val form = validatedForm() ?: return
        val (_, restartMain) = persist(form)
        if (restartMain) startMain() else finish()
    }

    /** 保存してから Cloudflare Access のログイン画面を開く。戻ると一覧の状態表示を読み直す。 */
    private fun loginClicked() {
        val form = validatedForm() ?: return
        if (!form.externalUrl.startsWith("https://", ignoreCase = true)) {
            Toast.makeText(this, "Cloudflare Access のログインには https の外部 URL が必要です", Toast.LENGTH_LONG)
                .show()
            return
        }
        val (record, _) = persist(form)
        startActivity(CloudflareLoginActivity.intent(this, record.id))
    }

    /** 入力を検証して保存用の接続先を作る。不正なら通知して null を返す。 */
    private fun validatedForm(): ServerProfileRecord? {
        val externalValue = url.text.toString().trim()
        val lanValue = lan.text.toString().trim()
        val hasCredentials = cfId.text.isNotEmpty() || username.text.isNotEmpty()
        try {
            require(cfId.text.isEmpty() == cfSecret.text.isEmpty()) {
                "CF Access の ID と Secret は両方入力してください"
            }
            require(username.text.isEmpty() == password.text.isEmpty()) {
                "Basic 認証のユーザー名とパスワードは両方入力してください"
            }
            require(isConnectionUrlAllowed(externalValue, hasCredentials)) {
                "URL を確認してください。認証情報を使う公開接続先には HTTPS が必要です"
            }
            require(lanValue.isEmpty() || isConnectionUrlAllowed(lanValue, hasCredentials)) {
                "LAN URL を確認してください。認証情報を使う公開接続先には HTTPS が必要です"
            }
        } catch (e: IllegalArgumentException) {
            Toast.makeText(this, e.message ?: "保存できませんでした", Toast.LENGTH_LONG).show()
            return null
        }
        return ServerProfileRecord(
            id = existing?.id ?: UUID.randomUUID().toString(),
            name = name.text.toString().trim().ifEmpty { defaultProfileName(externalValue) },
            externalUrl = externalValue,
            subDirectory = subdir.text.toString().trim(),
            lanUrl = lanValue,
            cfId = cfId.text.toString(),
            cfSecret = cfSecret.text.toString(),
            username = username.text.toString(),
            password = password.text.toString(),
        )
    }

    /**
     * 入力を保存する。ポート・指紋・Cookie は読み直した保存内容から引き継ぐ (起動中の変更を巻き戻さないため)。
     *
     * @return 保存した接続先と、起動中の [MainActivity] を作り直す必要があるか
     */
    private fun persist(form: ServerProfileRecord): Pair<ServerProfileRecord, Boolean> {
        val base = loadOrEmpty()
        val current = base.find(form.id)
        val record =
            form.copy(
                port = current?.port ?: 0,
                fingerprint = current?.fingerprint.orEmpty(),
                cfAccessCookies = cookiesForExternalUrl(current, form.externalUrl),
            )
        val merged =
            base.upsert(record).let { if (it.selectedId == null) it.select(record.id) else it }
        store.save(merged)
        existing = record
        val restart = base.selectedId == null || base.selectedId == record.id
        return Pair(record, restart)
    }

    private fun loadOrEmpty(): ServerProfileList =
        try {
            store.load()
        } catch (_: Exception) {
            Toast.makeText(this, "保存済み設定を復号できません。再登録してください。", Toast.LENGTH_LONG).show()
            ServerProfileList(null, emptyList())
        }

    private fun startMain() {
        startActivity(
            Intent(this, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
        )
    }

    private fun addField(body: LinearLayout, label: String, secret: Boolean = false): EditText =
        EditText(this).apply {
            hint = label
            inputType =
                if (secret) InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
                else InputType.TYPE_CLASS_TEXT
            body.addView(
                this,
                ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                ),
            )
        }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    companion object {
        private const val EXTRA_PROFILE_ID = "profileId"

        /**
         * 編集画面を開く。
         *
         * @param context 起点の Context
         * @param profileId 編集する接続先の id。null なら新規追加
         */
        fun start(context: Context, profileId: String?) {
            context.startActivity(
                Intent(context, ProfileEditActivity::class.java).apply {
                    profileId?.let { putExtra(EXTRA_PROFILE_ID, it) }
                }
            )
        }
    }
}
