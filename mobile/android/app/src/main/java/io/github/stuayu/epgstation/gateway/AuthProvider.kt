package io.github.stuayu.epgstation.gateway

import java.io.*
import java.net.*
import okhttp3.*
import okio.ByteString.Companion.encodeUtf8

/** 上流要求に設定する認証情報。 */
interface AuthProvider {
    /** Authorization ヘッダーを使用するか。 */
    val authorization: Boolean
        get() = false

    /** 認証ヘッダーを追加する。 */
    fun apply(headers: MutableMap<String, String>)
}

/** Cloudflare Access のサービス認証。 */
class CloudflareAccessServiceToken(private val id: String, private val secret: String) :
    AuthProvider {
    override fun apply(headers: MutableMap<String, String>) {
        headers["CF-Access-Client-Id"] = id
        headers["CF-Access-Client-Secret"] = secret
    }
}

/** HTTP Basic 認証。 */
class BasicAuth(private val user: String, private val password: String) : AuthProvider {
    override val authorization = true

    override fun apply(headers: MutableMap<String, String>) {
        headers["Authorization"] = "Basic " + "$user:$password".encodeUtf8().base64()
    }
}

/** 任意の認証ヘッダー。 */
class CustomHeader(private val name: String, private val value: String) : AuthProvider {
    override val authorization
        get() = name.equals("Authorization", true)

    override fun apply(headers: MutableMap<String, String>) {
        headers[name] = value
    }
}
