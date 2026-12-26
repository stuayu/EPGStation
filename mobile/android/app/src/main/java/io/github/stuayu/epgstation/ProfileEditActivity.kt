package io.github.stuayu.epgstation

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.text.InputType
import android.text.Spannable
import android.text.SpannableStringBuilder
import android.text.style.ForegroundColorSpan
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import java.util.UUID

/** 接続先の追加・編集画面。 */
class ProfileEditActivity : Activity() {
    private lateinit var store: ProfileStore
    private lateinit var ui: SettingsUi
    private var existing: ServerProfileRecord? = null
    private lateinit var name: SettingsUi.Field
    private lateinit var url: SettingsUi.Field
    private lateinit var subdir: SettingsUi.Field
    private lateinit var lan: SettingsUi.Field
    private lateinit var cfId: SettingsUi.Field
    private lateinit var cfSecret: SettingsUi.Field
    private lateinit var username: SettingsUi.Field
    private lateinit var password: SettingsUi.Field
    private lateinit var cfStatus: TextView
    private lateinit var testResult: TextView
    private lateinit var authBody: LinearLayout
    private lateinit var authToggle: TextView
    private var testing = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = ProfileStore(this)
        ui = SettingsUi(this)
        existing = intent.getStringExtra(EXTRA_PROFILE_ID)?.let { loadOrEmpty().find(it) }
        val screenTitle = if (existing == null) "接続先を追加" else "接続先を編集"
        title = screenTitle
        val uri = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
        val body = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }

        // 接続先 (外出先から使う URL)
        name = ui.field("表示名", "例: 自宅の EPGStation", "一覧に表示する名前です。空なら URL から付けます")
        url =
            ui.field(
                "外部 URL",
                "https://epg.example.com",
                "外出先から接続する URL です。https:// を省略すると https として扱います",
                inputType = uri,
                required = true,
            )
        subdir =
            ui.field(
                "サブディレクトリ",
                "/epgstation",
                "リバースプロキシで EPGStation を /epgstation のような場所に置いているときだけ入力します",
            )
        val connectCard = ui.card("接続先", "サーバーの場所を入力します")
        connectCard.addView(name.view)
        connectCard.addView(url.view)
        connectCard.addView(subdir.view)
        connectCard.addView(
            ui.secondaryButton("接続を確認") { testClicked() }
                .also {
                    it.layoutParams =
                        LinearLayout.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT,
                                ViewGroup.LayoutParams.WRAP_CONTENT,
                            )
                            .apply { topMargin = ui.dp(16) }
                }
        )
        testResult =
            ui.text("", 13f, ui.textSecondary).apply {
                setPadding(ui.dp(2), ui.dp(8), 0, 0)
                visibility = View.GONE
            }
        connectCard.addView(testResult)
        body.addView(connectCard)

        // 自宅 LAN
        lan =
            ui.field(
                "LAN URL",
                "http://192.168.1.10:8888",
                "自宅の Wi-Fi にいるときは、こちらを優先して接続します。外では外部 URL に切り替わります",
                inputType = uri,
                imeNext = true,
            )
        val lanCard = ui.card("自宅の LAN (任意)", "自宅では LAN 経由のほうが速く、通信量も使いません")
        lanCard.addView(lan.view)
        body.addView(lanCard)

        // 認証 (必要なときだけ開く)
        cfId = ui.field("Client ID", "CF-Access-Client-Id の値", null)
        cfSecret = ui.field("Client Secret", "CF-Access-Client-Secret の値", null, secret = true)
        username = ui.field("ユーザー名", "Basic 認証のユーザー名", null)
        password = ui.field("パスワード", "Basic 認証のパスワード", null, secret = true, imeNext = false)
        cfStatus =
            ui.text("", 13f, ui.textSecondary).apply { setPadding(0, ui.dp(10), 0, ui.dp(8)) }
        authBody = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        authBody.addView(
            ui.text("Cloudflare Access", 14f, ui.textPrimary, bold = true).apply {
                setPadding(0, ui.dp(12), 0, 0)
            }
        )
        authBody.addView(
            ui.text(
                    "Service Token (ID と Secret) を入力するか、下のボタンでログインして Cookie を取り込みます",
                    12f,
                    ui.textSecondary,
                )
                .apply { setPadding(0, ui.dp(2), 0, 0) }
        )
        authBody.addView(cfId.view)
        authBody.addView(cfSecret.view)
        authBody.addView(cfStatus)
        authBody.addView(ui.secondaryButton("Cloudflare Access にログイン") { loginClicked() })
        authBody.addView(
            ui.text(
                    "Google を ID プロバイダーにしている場合、アプリ内の画面では Google がログインを拒否することがあります。その場合は Service Token を使ってください",
                    12f,
                    ui.textSecondary,
                )
                .apply { setPadding(ui.dp(2), ui.dp(8), 0, 0) }
        )
        authBody.addView(
            ui.text("Basic 認証", 14f, ui.textPrimary, bold = true).apply {
                setPadding(0, ui.dp(20), 0, 0)
            }
        )
        authBody.addView(username.view)
        authBody.addView(password.view)
        val authCard = ui.card(null)
        authToggle =
            ui.text("", 16f, ui.textPrimary, bold = true).apply {
                minimumHeight = ui.dp(32)
                gravity = Gravity.CENTER_VERTICAL
                setOnClickListener { setAuthExpanded(authBody.visibility != View.VISIBLE) }
            }
        authCard.addView(authToggle)
        authCard.addView(authBody)
        body.addView(authCard)

        existing?.let { fillFrom(it) }
        val hasAuth =
            existing?.let {
                it.cfId.isNotEmpty() || it.username.isNotEmpty() || it.cfAccessCookies.isNotEmpty()
            } == true
        setAuthExpanded(hasAuth)

        val bottom = ui.bottomBar(ui.primaryButton("保存して接続") { saveClicked() })
        setContentView(ui.screen(screenTitle, body, bottom) { finish() })
    }

    /** 認証の入力欄を開閉する。入力済みの項目があるときは最初から開く。 */
    private fun setAuthExpanded(expanded: Boolean) {
        authBody.visibility = if (expanded) View.VISIBLE else View.GONE
        authToggle.text = (if (expanded) "▾ " else "▸ ") + "認証 (任意)"
    }

    override fun onResume() {
        super.onResume()
        refreshCfStatus()
    }

    private fun fillFrom(record: ServerProfileRecord) {
        name.edit.setText(record.name)
        url.edit.setText(record.externalUrl)
        subdir.edit.setText(record.subDirectory)
        lan.edit.setText(record.lanUrl)
        cfId.edit.setText(record.cfId)
        cfSecret.edit.setText(record.cfSecret)
        username.edit.setText(record.username)
        password.edit.setText(record.password)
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

    /** URL の入力を整える。前後の空白と末尾の / を除き、スキームが無ければ接続先に応じて補う。 */
    private fun normalizeUrl(raw: String): String {
        val trimmed = raw.trim().trimEnd('/')
        if (trimmed.isEmpty()) return trimmed
        return if (trimmed.contains("://")) trimmed else "${defaultScheme(trimmed)}://$trimmed"
    }

    /**
     * 入力を検証して保存用の接続先を作る。不正な欄には、その場にエラーを出して最初の欄へ移る。
     *
     * @return 保存用の接続先。不正なら null
     */
    private fun validatedForm(): ServerProfileRecord? {
        listOf(url, lan, cfId, cfSecret, username, password).forEach { it.setError(null) }
        val externalValue = normalizeUrl(url.value)
        val lanValue = normalizeUrl(lan.value)
        val hasCredentials = cfId.value.isNotEmpty() || username.value.isNotEmpty()
        var firstError: SettingsUi.Field? = null
        fun fail(field: SettingsUi.Field, message: String) {
            field.setError(message)
            if (firstError == null) firstError = field
        }
        if (externalValue.isEmpty()) {
            fail(url, "外部 URL を入力してください")
        } else if (!isConnectionUrlAllowed(externalValue, hasCredentials)) {
            fail(
                url,
                if (hasCredentials) "認証情報を使う公開 URL には https が必要です (例: https://epg.example.com)"
                else "URL の形式が正しくありません (例: https://epg.example.com)",
            )
        }
        if (lanValue.isNotEmpty() && !isConnectionUrlAllowed(lanValue, hasCredentials)) {
            fail(lan, "LAN URL の形式が正しくありません (例: http://192.168.1.10:8888)")
        }
        if (cfId.value.isEmpty() != cfSecret.value.isEmpty()) {
            fail(
                if (cfId.value.isEmpty()) cfId else cfSecret,
                "Client ID と Client Secret は両方入力してください",
            )
        }
        if (username.value.isEmpty() != password.value.isEmpty()) {
            fail(if (username.value.isEmpty()) username else password, "ユーザー名とパスワードは両方入力してください")
        }
        firstError?.let {
            // 認証の欄が不正なら、閉じたままにせず開く
            if (it === cfId || it === cfSecret || it === username || it === password)
                setAuthExpanded(true)
            it.edit.requestFocus()
            return null
        }
        url.edit.setText(externalValue)
        if (lanValue.isNotEmpty()) lan.edit.setText(lanValue)
        return ServerProfileRecord(
            id = existing?.id ?: UUID.randomUUID().toString(),
            name = name.value.trim().ifEmpty { defaultProfileName(externalValue) },
            externalUrl = externalValue,
            subDirectory = subdir.value.trim(),
            lanUrl = lanValue,
            cfId = cfId.value,
            cfSecret = cfSecret.value,
            username = username.value,
            password = password.value,
        )
    }

    /** 入力した URL へ届くかを確かめる。保存はしない。外部 URL と、入力があれば LAN URL を順に確かめる。 */
    private fun testClicked() {
        if (testing) return
        val form = validatedForm() ?: return
        testing = true
        showTestResult("確認しています…", ui.textSecondary)
        val targets = buildList {
            add("外部 URL" to form.externalUrl)
            if (form.lanUrl.isNotEmpty()) add("LAN URL" to form.lanUrl)
        }
        Thread {
                val lines =
                    targets.map { (label, base) ->
                        val result =
                            ConnectionTester.test(
                                base,
                                form.subDirectory,
                                form.cfId,
                                form.cfSecret,
                                form.username,
                                form.password,
                            )
                        label to result
                    }
                runOnUiThread {
                    testing = false
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    renderTestResults(lines)
                }
            }
            .start()
    }

    private fun renderTestResults(lines: List<Pair<String, ConnectionTestResult>>) {
        val text = SpannableStringBuilder()
        lines.forEachIndexed { index, (label, result) ->
            if (index > 0) text.append("\n")
            val (mark, message, color) =
                when (result) {
                    is ConnectionTestResult.Reachable ->
                        Triple(
                            "✓",
                            "接続できました" + (result.version?.let { " (EPGStation $it)" } ?: ""),
                            ui.success,
                        )
                    ConnectionTestResult.NeedsAuth ->
                        Triple("!", "サーバーに届きました。認証が必要です (認証の欄を確認してください)", ui.textSecondary)
                    is ConnectionTestResult.Failed -> Triple("✗", result.reason, ui.error)
                }
            val start = text.length
            text.append("$mark $label: $message")
            text.setSpan(
                ForegroundColorSpan(color),
                start,
                text.length,
                Spannable.SPAN_EXCLUSIVE_EXCLUSIVE,
            )
        }
        testResult.text = text
        testResult.visibility = View.VISIBLE
    }

    private fun showTestResult(message: String, color: Int) {
        testResult.text = message
        testResult.setTextColor(color)
        testResult.visibility = View.VISIBLE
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
