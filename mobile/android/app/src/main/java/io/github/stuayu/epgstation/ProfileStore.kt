package io.github.stuayu.epgstation

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * 接続先の一覧を、Keystore の暗号鍵で AES-GCM 暗号化して保存する。
 *
 * 旧形式 (単一プロファイル + 別保存のポート) を読んだときは、新形式へ移行して保存し直す。
 */
class ProfileStore(context: Context) {
    private val prefs = context.getSharedPreferences("mobile_profile", Context.MODE_PRIVATE)
    private val key: SecretKey
        get() {
            val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            (store.getKey(ALIAS, null) as? SecretKey)?.let {
                return it
            }
            val generator =
                KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
            generator.init(
                KeyGenParameterSpec.Builder(
                        ALIAS,
                        KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                    )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .build()
            )
            return generator.generateKey()
        }

    /**
     * 保存済みの接続先一覧を読む。未保存なら空の一覧を返す。旧形式だったときは移行して保存し直す。
     *
     * @return 接続先一覧
     * @throws IllegalStateException 保存内容を復号できないとき (鍵の喪失など)
     */
    @Synchronized
    fun load(): ServerProfileList {
        val encoded =
            prefs.getString("profile", null) ?: return ServerProfileList(null, emptyList())
        val iv = prefs.getString("iv", null) ?: error("Missing profile IV")
        val text = decrypt(iv, encoded)
        val list =
            ServerProfileJson.decode(text, prefs.getInt("port", 0)) { UUID.randomUUID().toString() }
        if (!ServerProfileJson.isListFormat(text)) {
            save(list)
            check(prefs.edit().remove("port").commit())
        }
        return list
    }

    /**
     * 接続先一覧を暗号化して保存する。
     *
     * @param list 保存する一覧
     */
    @Synchronized
    fun save(list: ServerProfileList) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        val encrypted = cipher.doFinal(ServerProfileJson.encode(list).toByteArray(Charsets.UTF_8))
        check(
            prefs
                .edit()
                .putString("iv", Base64.encodeToString(cipher.iv, Base64.NO_WRAP))
                .putString("profile", Base64.encodeToString(encrypted, Base64.NO_WRAP))
                .commit()
        )
    }

    /**
     * 読み直した一覧へ変換を適用して保存する。ポートや指紋など、起動中に変わる値の書き込みに使う。
     *
     * @param transform 一覧の変換関数
     * @return 保存後の一覧
     */
    @Synchronized
    fun update(transform: (ServerProfileList) -> ServerProfileList): ServerProfileList {
        val next = transform(load())
        save(next)
        return next
    }

    private fun decrypt(iv: String, encoded: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(
            Cipher.DECRYPT_MODE,
            key,
            GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP)),
        )
        return String(cipher.doFinal(Base64.decode(encoded, Base64.NO_WRAP)), Charsets.UTF_8)
    }

    companion object {
        private const val ALIAS = "epgstation.mobile.profile.v1"
    }
}
