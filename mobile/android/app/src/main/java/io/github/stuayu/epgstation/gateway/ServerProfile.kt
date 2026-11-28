package io.github.stuayu.epgstation.gateway

import java.io.*
import java.net.*
import okhttp3.*

/** 接続先と上流認証情報。 */
data class ServerProfile(
    val id: String,
    val externalUrl: String,
    val subDirectory: String = "",
    val lanUrl: String? = null,
    val authProviders: List<AuthProvider> = emptyList(),
    /**
     * LAN 接続先を採用する条件になるサーバ指紋 ([serverFingerprint] の値)。 null なら同一性確認をせず、`/api/version` の成功だけで LAN
     * を採用する。
     */
    val expectedFingerprint: String? = null,
) {
    init {
        require(authProviders.count { it.authorization } <= 1) {
            "Conflicting Authorization providers"
        }
    }
}
