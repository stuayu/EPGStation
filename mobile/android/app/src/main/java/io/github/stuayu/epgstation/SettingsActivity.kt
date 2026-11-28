package io.github.stuayu.epgstation

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.os.Bundle
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast

/**
 * 接続先 (サーバ) の一覧画面。追加・編集・削除・選択を行う。
 *
 * ランチャーとして起動したときは、選択中の接続先があれば一覧を出さずに [MainActivity] へ進む。 アプリ内 (`EpgsApp.openConnectionSettings()`)
 * から開いたときは、常に一覧を出す。
 */
class SettingsActivity : Activity() {
    private lateinit var store: ProfileStore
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
        val body =
            LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                val p = dp(16)
                setPadding(p, p, p, p)
            }
        listBody =
            LinearLayout(this)
                .apply { orientation = LinearLayout.VERTICAL }
                .also { body.addView(it) }
        body.addView(
            Button(this).apply {
                text = "サーバを追加"
                setOnClickListener { ProfileEditActivity.start(this@SettingsActivity, null) }
            }
        )
        setContentView(ScrollView(this).apply { addView(body) })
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
            body.addView(TextView(this).apply { text = "接続先が登録されていません。" })
        }
        list.profiles.forEach { body.addView(profileRow(it, it.id == list.selectedId)) }
    }

    private fun profileRow(profile: ServerProfileRecord, selected: Boolean): LinearLayout =
        LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val p = dp(12)
            setPadding(p, p, p, p)
            addView(
                TextView(context).apply {
                    text = (if (selected) "[選択中] " else "") + profile.name
                    textSize = 18f
                }
            )
            val detail =
                if (profile.lanUrl.isEmpty()) profile.externalUrl
                else "${profile.externalUrl}\nLAN: ${profile.lanUrl}"
            addView(
                TextView(context).apply {
                    text = detail
                    textSize = 14f
                }
            )
            addView(
                LinearLayout(context).apply {
                    orientation = LinearLayout.HORIZONTAL
                    addView(button("選択") { select(profile.id) })
                    addView(
                        button("編集") {
                            ProfileEditActivity.start(this@SettingsActivity, profile.id)
                        }
                    )
                    addView(button("削除") { confirmDelete(profile) })
                }
            )
        }

    private fun button(label: String, onClick: () -> Unit): Button =
        Button(this).apply {
            text = label
            setOnClickListener { onClick() }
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

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    companion object {
        /** アプリ内から開いたことを示す extra。ランチャー起動時の自動遷移を止める。 */
        const val EXTRA_OPENED_FROM_APP = "openedFromApp"
    }
}
