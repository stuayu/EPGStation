package io.github.stuayu.epgstation.gateway

import java.io.*
import java.net.*
import java.util.concurrent.ConcurrentHashMap
import okhttp3.*

/** 上流 Cookie をローカル WebView と分離して保持する。 */
internal class GatewayCookieJar : CookieJar {
    private val cookies = ConcurrentHashMap<String, Cookie>()

    override fun saveFromResponse(url: HttpUrl, incoming: List<Cookie>) {
        incoming.forEach { cookies["${it.domain}|${it.path}|${it.name}"] = it }
    }

    override fun loadForRequest(url: HttpUrl): List<Cookie> =
        cookies.values.filter { it.expiresAt > System.currentTimeMillis() && it.matches(url) }
}
