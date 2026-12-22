package io.github.stuayu.epgstation

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.os.Bundle
import android.view.Gravity
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.Toast

/**
 * 接続先 (サーバ) の一覧画面。追加・編集・削除・選択を行う。
 *
 * ランチャーとして起動したときは、選択中の接続先があれば一覧を出さずに [MainActivity] へ進む。 アプリ内 (`EpgsApp.openConnectionSettings()`)
 * から開いたときは、常に一覧を出す。
 */
class SettingsActivity : Activity() {
    private lateinit var store: ProfileStore
    private lateinit var ui: SettingsUi
    private var listBody: LinearLayout? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = ProfileStore(this)
        if (!intent.getBooleanExtra(EXTRA_OPENED_FROM_APP, false)) {
            val list = loadOrEmpty()
            if (list.profiles.isEmpty()) {
                ProfileEditActivity.start(this, null)
                finish()
                return
            }
            if (list.selected() != null) {
                startMain()
                finish()
                return
            }
        }
        ui = SettingsUi(this)
        val body = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        listBody = body
        val bottom =
            ui.bottomBar(ui.primaryButton("接続先を追加") { ProfileEditActivity.start(this, null) })
        // アプリ内から開いたときだけ、戻るボタンを出す (ランチャーから開いたときの戻る先は無い)
        val onBack: (() -> Unit)? =
            if (intent.getBooleanExtra(EXTRA_OPENED_FROM_APP, false)) ({ finish() }) else null
        setContentView(ui.screen("接続先", body, bottom, onBack))
    }

    override fun onResume() {
        super.onResume()
        render(loadOrEmpty())
    }

    /** 一覧を描き直す。 */
    private fun render(list: ServerProfileList) {
        val body = listBody ?: return
        body.removeAllViews()
        if (list.profiles.isEmpty()) {
            body.addView(ui.card("接続先がありません", "下の「接続先を追加」から、EPGStation のサーバーを登録してください"))
            return
        }
        list.profiles.forEach { body.addView(profileCard(it, it.id == list.selectedId)) }
    }

    /** 接続先 1 件のカード。使用中の接続先には印を付け、「接続」はその接続先へ切り替えて開く。 */
    private fun profileCard(profile: ServerProfileRecord, selected: Boolean): LinearLayout {
        val card = ui.card(null)
        val titleRow =
            LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
            }
        titleRow.addView(
            ui.text(profile.name, 18f, ui.textPrimary, bold = true),
            LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
        )
        if (selected) titleRow.addView(ui.badge("使用中", ui.success))
        card.addView(titleRow)
        card.addView(
            ui.text(profile.externalUrl + subDirectoryText(profile), 13f, ui.textSecondary).apply {
                setPadding(0, ui.dp(6), 0, 0)
            }
        )
        if (profile.lanUrl.isNotEmpty()) {
            card.addView(
                ui.text("LAN: ${profile.lanUrl}", 13f, ui.textSecondary).apply {
                    setPadding(0, ui.dp(2), 0, 0)
                }
            )
        }
        val authLabel = authSummary(profile)
        if (authLabel != null) {
            card.addView(
                ui.text(authLabel, 12f, ui.textSecondary).apply { setPadding(0, ui.dp(2), 0, 0) }
            )
        }
        val actions =
            LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(0, ui.dp(12), 0, 0)
            }
        actions.addView(
            ui.primaryButton(if (selected) "開く" else "この接続先で開く") { select(profile.id) },
            LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
        )
        actions.addView(ui.textButton("編集") { ProfileEditActivity.start(this, profile.id) })
        actions.addView(ui.textButton("削除", ui.error) { confirmDelete(profile) })
        card.addView(actions)
        return card
    }

    private fun subDirectoryText(profile: ServerProfileRecord): String {
        val sub = profile.subDirectory.trim().trim('/')
        return if (sub.isEmpty()) "" else "/$sub"
    }

    /** 保存してある認証の種類を、値を出さずに短く示す。 */
    private fun authSummary(profile: ServerProfileRecord): String? {
        val parts = buildList {
            if (profile.cfId.isNotEmpty()) add("Cloudflare Access (Service Token)")
            if (profile.cfAccessCookies.isNotEmpty()) add("Cloudflare Access (ログイン済み)")
            if (profile.username.isNotEmpty()) add("Basic 認証")
        }
        return if (parts.isEmpty()) null else "認証: " + parts.joinToString("、")
    }

    /** 接続先を選択して [MainActivity] を作り直す。 */
    private fun select(id: String) {
        try {
            store.save(loadOrEmpty().select(id))
        } catch (e: IllegalArgumentException) {
            Toast.makeText(this, "接続先を選択できませんでした", Toast.LENGTH_LONG).show()
            return
        }
        startMain()
    }

    private fun confirmDelete(profile: ServerProfileRecord) {
        AlertDialog.Builder(this)
            .setTitle("接続先を削除")
            .setMessage("「${profile.name}」を削除します。保存した認証情報と Cloudflare Access の Cookie も消えます。")
            .setPositiveButton("削除") { _, _ ->
                store.save(loadOrEmpty().remove(profile.id))
                render(loadOrEmpty())
            }
            .setNegativeButton("キャンセル", null)
            .show()
    }

    /** 保存内容を読む。復号できないときは通知して空の一覧を返す (次の保存で上書きされる)。 */
    private fun loadOrEmpty(): ServerProfileList =
        try {
            store.load()
        } catch (_: Exception) {
            Toast.makeText(this, "保存済み設定を復号できません。再登録してください。", Toast.LENGTH_LONG).show()
            ServerProfileList(null, emptyList())
        }

    /** 選択中の接続先で [MainActivity] を新しく作る。以前の画面とゲートウェイは破棄する。 */
    private fun startMain() {
        startActivity(
            Intent(this, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
        )
    }

    companion object {
        /** アプリ内から開いたことを示す extra。ランチャー起動時の自動遷移を止める。 */
        const val EXTRA_OPENED_FROM_APP = "openedFromApp"
    }
}
