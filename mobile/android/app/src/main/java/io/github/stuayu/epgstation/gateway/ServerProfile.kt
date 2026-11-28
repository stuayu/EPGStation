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
) {
    init {
        require(authProviders.count { it.authorization } <= 1) {
            "Conflicting Authorization providers"
        }
    }
}
