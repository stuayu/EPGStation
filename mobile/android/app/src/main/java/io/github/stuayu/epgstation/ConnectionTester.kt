package io.github.stuayu.epgstation

import java.util.concurrent.TimeUnit
import okhttp3.Credentials
import okhttp3.OkHttpClient
import okhttp3.Request

/** 接続確認の結果。 */
sealed class ConnectionTestResult {
    /** サーバーに届き、EPGStation の応答を受けた。 */
    data class Reachable(val version: String?) : ConnectionTestResult()

    /** サーバーには届いたが、認証が要る (資格情報が無い・誤り)。 */
    data object NeedsAuth : ConnectionTestResult()

    /** 届かなかった・EPGStation ではなかった。理由は利用者向けの文言。 */
    data class Failed(val reason: String) : ConnectionTestResult()
}

/**
 * 接続先の URL へ `GET /api/version` を送り、届くかを確かめる。保存前の入力でも使える。 認証情報は、その入力があるときだけ付ける。リダイレクトは追わない
 * (ログイン画面への転送を成功と取り違えないため)。
 */
object ConnectionTester {
    private val client: OkHttpClient =
        OkHttpClient.Builder()
            .connectTimeout(5, TimeUnit.SECONDS)
            .readTimeout(5, TimeUnit.SECONDS)
            .callTimeout(8, TimeUnit.SECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
            .build()

    /** `<baseUrl>/<subDirectory>/api/version` の URL を作る。 */
    fun versionUrl(baseUrl: String, subDirectory: String): String {
        val sub = subDirectory.trim().trim('/')
        return baseUrl.trim().trimEnd('/') + (if (sub.isEmpty()) "" else "/$sub") + "/api/version"
    }

    /** ブロックする。呼び出し側がバックグラウンドで実行する。 */
    fun test(
        baseUrl: String,
        subDirectory: String,
        cfId: String,
        cfSecret: String,
        username: String,
        password: String,
    ): ConnectionTestResult {
        val request =
            try {
                Request.Builder()
                    .url(versionUrl(baseUrl, subDirectory))
                    .get()
                    .apply {
                        if (cfId.isNotEmpty() && cfSecret.isNotEmpty()) {
                            header("CF-Access-Client-Id", cfId)
                            header("CF-Access-Client-Secret", cfSecret)
                        }
                        if (username.isNotEmpty() && password.isNotEmpty()) {
                            header("Authorization", Credentials.basic(username, password))
                        }
                    }
                    .build()
            } catch (_: IllegalArgumentException) {
                return ConnectionTestResult.Failed("URL の形式が正しくありません")
            }
        return try {
            client.newCall(request).execute().use { response ->
                when {
                    response.isSuccessful -> {
                        val body = response.body?.string().orEmpty()
                        val version =
                            Regex("\"version\"\\s*:\\s*\"([^\"]+)\"")
                                .find(body)
                                ?.groupValues
                                ?.get(1)
                        if (version == null) {
                            ConnectionTestResult.Failed(
                                "応答が EPGStation のものではありません (サブディレクトリを確認してください)"
                            )
                        } else {
                            ConnectionTestResult.Reachable(version)
                        }
                    }
                    response.code == 401 || response.code == 403 -> ConnectionTestResult.NeedsAuth
                    response.isRedirect -> ConnectionTestResult.NeedsAuth
                    response.code == 404 ->
                        ConnectionTestResult.Failed(
                            "サーバーには届きましたが、EPGStation が見つかりません (サブディレクトリを確認してください)"
                        )
                    else -> ConnectionTestResult.Failed("サーバーがエラーを返しました (HTTP ${response.code})")
                }
            }
        } catch (_: java.net.UnknownHostException) {
            ConnectionTestResult.Failed("ホスト名を解決できません。URL を確認してください")
        } catch (_: java.net.SocketTimeoutException) {
            ConnectionTestResult.Failed("応答がありません (時間切れ)。ネットワークと URL を確認してください")
        } catch (_: javax.net.ssl.SSLException) {
            ConnectionTestResult.Failed("安全な接続を確立できません (証明書または https の設定を確認してください)")
        } catch (_: java.io.IOException) {
            ConnectionTestResult.Failed("接続できません。ネットワークと URL を確認してください")
        }
    }
}
