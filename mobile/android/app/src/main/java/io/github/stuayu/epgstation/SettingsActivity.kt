package io.github.stuayu.epgstation

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.text.InputType
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Toast
import org.json.JSONObject

class SettingsActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val store = ProfileStore(this)
        try {
            if (store.load() != null) {
                openApp()
                return
            }
        } catch (_: Exception) {
            Toast.makeText(this, "保存済み設定を復号できません。再登録してください。", Toast.LENGTH_LONG).show()
        }
        val body =
            LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                val p = (16 * resources.displayMetrics.density).toInt()
                setPadding(p, p, p, p)
            }
        fun field(label: String, secret: Boolean = false): EditText =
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
        val url = field("外部 URL (https://...)")
        val subdir = field("サブディレクトリ (任意)")
        val lan = field("LAN URL (任意)")
        val cfId = field("CF Access Client ID (任意)")
        val cfSecret = field("CF Access Client Secret (任意)", true)
        val username = field("Basic 認証ユーザー名 (任意)")
        val password = field("Basic 認証パスワード (任意)", true)
        body.addView(
            Button(this).apply {
                text = "保存して接続"
                setOnClickListener {
                    try {
                        require(cfId.text.isEmpty() == cfSecret.text.isEmpty()) {
                            "CF Access の ID と Secret は両方入力してください"
                        }
                        require(username.text.isEmpty() == password.text.isEmpty()) {
                            "Basic 認証のユーザー名とパスワードは両方入力してください"
                        }
                        val hasCredentials = cfId.text.isNotEmpty() || username.text.isNotEmpty()
                        val externalValue = url.text.toString().trim()
                        val lanValue = lan.text.toString().trim()
                        require(isConnectionUrlAllowed(externalValue, hasCredentials)) {
                            "URL を確認してください。認証情報を使う公開接続先には HTTPS が必要です"
                        }
                        require(
                            lanValue.isEmpty() || isConnectionUrlAllowed(lanValue, hasCredentials)
                        ) {
                            "LAN URL を確認してください。認証情報を使う公開接続先には HTTPS が必要です"
                        }
                        store.save(
                            JSONObject()
                                .put("externalUrl", url.text.toString().trim())
                                .put("subDirectory", subdir.text.toString().trim())
                                .put("lanUrl", lanValue)
                                .put("cfId", cfId.text.toString())
                                .put("cfSecret", cfSecret.text.toString())
                                .put("username", username.text.toString())
                                .put("password", password.text.toString())
                        )
                        openApp()
                    } catch (e: Exception) {
                        Toast.makeText(
                                this@SettingsActivity,
                                e.message ?: "保存できませんでした",
                                Toast.LENGTH_LONG,
                            )
                            .show()
                    }
                }
            }
        )
        setContentView(ScrollView(this).apply { addView(body) })
    }

    private fun openApp() {
        startActivity(Intent(this, MainActivity::class.java))
        finish()
    }
}
