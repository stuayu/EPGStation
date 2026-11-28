package io.github.stuayu.epgstation.share

/** 画像共有・保存 API が返すエラーコード。値は Web UI へ reject の code として渡す。 */
enum class ShareErrorCode(val wire: String, val message: String) {
    INVALID_DATA_URL("INVALID_DATA_URL", "画像データの形式が正しくありません"),
    PAYLOAD_TOO_LARGE("PAYLOAD_TOO_LARGE", "画像データが大きすぎます"),
    PERMISSION_DENIED("PERMISSION_DENIED", "ストレージへの書き込み許可がありません"),
    SAVE_FAILED("SAVE_FAILED", "画像を保存できませんでした"),
    SHARE_FAILED("SHARE_FAILED", "共有画面を開けませんでした"),
}

/** [ShareDataUrl.parse] の結果。 */
sealed class ShareDataUrlResult {
    /**
     * 検証を通った data URL。
     *
     * @property mimeType 画像の MIME 型 (image/jpeg か image/png)
     * @property extension ファイル拡張子 (jpg か png)
     * @property base64Payload Base64 部分 (デコードはしていない)
     * @property decodedSize デコード後の見込みバイト数
     */
    data class Ok(
        val mimeType: String,
        val extension: String,
        val base64Payload: String,
        val decodedSize: Long,
    ) : ShareDataUrlResult()

    /** 検証に失敗した。 */
    data class Error(val code: ShareErrorCode) : ShareDataUrlResult()
}

/** data URL の形式・サイズを検証する純粋関数群。デコード本体は Android 側 (バックグラウンド) で行う。 */
object ShareDataUrl {
    /** デコード後の画像サイズ上限 (20MB)。 */
    const val MAX_DECODED_BYTES: Long = 20L * 1024 * 1024

    private const val JPEG_PREFIX = "data:image/jpeg;base64,"
    private const val PNG_PREFIX = "data:image/png;base64,"

    /**
     * data URL を検証する。デコードは行わない。
     *
     * @param dataUrl `data:image/jpeg;base64,...` または `data:image/png;base64,...`
     * @param maxDecodedBytes デコード後サイズの上限 (テストで差し替える)
     * @return 検証結果
     */
    fun parse(dataUrl: String?, maxDecodedBytes: Long = MAX_DECODED_BYTES): ShareDataUrlResult {
        if (dataUrl == null) return ShareDataUrlResult.Error(ShareErrorCode.INVALID_DATA_URL)
        val mime: String
        val extension: String
        val payload: String
        when {
            dataUrl.startsWith(JPEG_PREFIX, ignoreCase = true) -> {
                mime = "image/jpeg"
                extension = "jpg"
                payload = dataUrl.substring(JPEG_PREFIX.length)
            }
            dataUrl.startsWith(PNG_PREFIX, ignoreCase = true) -> {
                mime = "image/png"
                extension = "png"
                payload = dataUrl.substring(PNG_PREFIX.length)
            }
            else -> return ShareDataUrlResult.Error(ShareErrorCode.INVALID_DATA_URL)
        }
        val length = payload.length
        if (length == 0 || length % 4 != 0) {
            return ShareDataUrlResult.Error(ShareErrorCode.INVALID_DATA_URL)
        }
        // 文字数から見込みのデコード後サイズを求める。巨大な入力は文字走査の前に弾く。
        val padding =
            when {
                payload.endsWith("==") -> 2
                payload.endsWith("=") -> 1
                else -> 0
            }
        val decodedSize = length / 4L * 3 - padding
        if (decodedSize > maxDecodedBytes) {
            return ShareDataUrlResult.Error(ShareErrorCode.PAYLOAD_TOO_LARGE)
        }
        if (decodedSize <= 0 || !isBase64Body(payload, length - padding)) {
            return ShareDataUrlResult.Error(ShareErrorCode.INVALID_DATA_URL)
        }
        return ShareDataUrlResult.Ok(mime, extension, payload, decodedSize)
    }

    /**
     * デコード後の先頭バイトが、宣言された画像形式のシグネチャと一致するか。
     *
     * @param mimeType image/jpeg か image/png
     * @param head デコード後の先頭バイト (4 バイト以上あること)
     * @return 一致すれば true
     */
    fun hasImageSignature(mimeType: String, head: ByteArray): Boolean {
        return when (mimeType) {
            "image/jpeg" ->
                head.size >= 3 &&
                    head[0] == 0xFF.toByte() &&
                    head[1] == 0xD8.toByte() &&
                    head[2] == 0xFF.toByte()
            "image/png" ->
                head.size >= 4 &&
                    head[0] == 0x89.toByte() &&
                    head[1] == 0x50.toByte() &&
                    head[2] == 0x4E.toByte() &&
                    head[3] == 0x47.toByte()
            else -> false
        }
    }

    /** 末尾の `=` を除いた本体が Base64 の文字だけか ([end] は本体の終端位置)。 */
    private fun isBase64Body(payload: String, end: Int): Boolean {
        for (i in 0 until end) {
            val c = payload[i]
            val ok = (c in 'A'..'Z') || (c in 'a'..'z') || (c in '0'..'9') || c == '+' || c == '/'
            if (!ok) return false
        }
        return true
    }
}
