package io.github.stuayu.epgstation.player

import androidx.media3.common.Metadata
import androidx.media3.common.util.UnstableApi
import androidx.media3.extractor.metadata.emsg.EventMessage
import androidx.media3.extractor.metadata.id3.PrivFrame

/**
 * HLS (fMP4) の emsg に入った ID3 timed metadata (ARIB 字幕など) を、JS へ渡す形に直す。
 *
 * JS は「ID3 PRIV の中身 (owner + 0x00 + private data)」か「ID3 タグ全体」のどちらでも受け取れる。
 * - ID3 として復号された PRIV フレームは、owner と private data を連結して渡す (iOS と同じ形)
 * - emsg のまま届いた ID3 メッセージは、メッセージの中身 (ID3 タグ全体) をそのまま渡す
 */
@UnstableApi
object TimedMetadataPayload {
    /** emsg が ID3 を運ぶときの scheme_id_uri (末尾の ID3 で判定する) */
    private const val ID3_SCHEME_MARKER = "ID3"

    /**
     * @param entry ExoPlayer が通知した metadata の 1 件
     * @return JS へ渡す中身。字幕の運び手ではない metadata は null
     */
    fun fromEntry(entry: Metadata.Entry): ByteArray? =
        when (entry) {
            is PrivFrame -> forPriv(entry.owner, entry.privateData)
            is EventMessage ->
                if (entry.schemeIdUri.contains(ID3_SCHEME_MARKER, ignoreCase = true))
                    entry.messageData
                else null
            else -> null
        }

    /**
     * ID3 PRIV の owner と private data を「owner + 0x00 + private data」に連結する。
     *
     * @param owner PRIV の owner (ISO-8859-1)
     * @param privateData PRIV の private data
     */
    fun forPriv(owner: String, privateData: ByteArray): ByteArray =
        owner.toByteArray(Charsets.ISO_8859_1) + byteArrayOf(0) + privateData
}
