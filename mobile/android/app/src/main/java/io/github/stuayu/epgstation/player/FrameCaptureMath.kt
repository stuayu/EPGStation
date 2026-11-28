package io.github.stuayu.epgstation.player

/** キャプチャ画像の形式。 `mimeType` は data URL の media type に使う。 */
enum class FrameFormat(val mimeType: String) {
    JPEG("image/jpeg"),
    PNG("image/png");

    companion object {
        /**
         * JS から渡された形式名を解釈する。 未指定 (null) は JPEG とする。
         *
         * @param name `jpeg` / `png` / null
         * @return 対応する形式。未知の名前は null
         */
        fun parse(name: String?): FrameFormat? {
            return when (name) {
                null -> JPEG
                "jpeg" -> JPEG
                "png" -> PNG
                else -> null
            }
        }
    }
}

/**
 * フレームキャプチャの要求内容。 検証済みの値だけを持つ。
 *
 * @param format 出力形式
 * @param qualityPercent JPEG の品質 (0〜100)。PNG では使わない
 * @param maxWidth 縮小後の最大幅。null なら縮小しない
 */
data class FrameCaptureOptions(
    val format: FrameFormat,
    val qualityPercent: Int,
    val maxWidth: Int?,
) {
    companion object {
        /**
         * JS から渡された値を検証して要求内容を作る。
         *
         * @param format `jpeg` / `png` / null (既定 jpeg)
         * @param quality 0 以上 1 以下の品質。null は既定 0.9
         * @param maxWidth 1 以上の縮小幅。null は縮小しない
         * @return 検証に通ったときの要求内容。どれか 1 つでも不正なら null
         */
        fun create(format: String?, quality: Double?, maxWidth: Int?): FrameCaptureOptions? {
            val parsedFormat = FrameFormat.parse(format) ?: return null
            val percent = FrameCaptureMath.qualityPercent(quality) ?: return null
            if (maxWidth != null && maxWidth <= 0) return null
            return FrameCaptureOptions(parsedFormat, percent, maxWidth)
        }
    }
}

/** フレームキャプチャで使う寸法と品質の計算。 Android の API に依存しない純粋関数。 */
object FrameCaptureMath {
    /** JPEG の既定品質 (0〜1)。 */
    const val DEFAULT_QUALITY = 0.9

    /**
     * 品質 (0〜1) を JPEG の品質 (0〜100) へ変換する。 null は既定値を使う。
     *
     * @param quality 0 以上 1 以下の品質
     * @return 0〜100 の整数。範囲外・NaN・無限大は null
     */
    fun qualityPercent(quality: Double?): Int? {
        val value = quality ?: DEFAULT_QUALITY
        if (!value.isFinite() || value < 0.0 || value > 1.0) return null
        return Math.round(value * 100.0).toInt()
    }

    /**
     * 映像の向き (回転メタデータ) を適用した寸法を返す。 90 度・270 度の回転では幅と高さを入れ替える。
     *
     * @param width 映像の幅 (回転前)
     * @param height 映像の高さ (回転前)
     * @param rotationDegrees ExoPlayer の unappliedRotationDegrees
     * @return 表示上の (幅, 高さ)
     */
    fun orientedSize(width: Int, height: Int, rotationDegrees: Int): Pair<Int, Int> {
        val swap = rotationDegrees == 90 || rotationDegrees == 270
        return if (swap) Pair(height, width) else Pair(width, height)
    }

    /**
     * 縮小後の寸法を求める。 maxWidth が元の幅以上なら拡大せず元の寸法のまま返す。 アスペクト比は保つ。
     *
     * @param width 元の幅
     * @param height 元の高さ
     * @param maxWidth 縮小後の最大幅。null は縮小しない
     * @return (幅, 高さ)。元の寸法が 0 以下、または maxWidth が 0 以下のときは null
     */
    fun outputSize(width: Int, height: Int, maxWidth: Int?): Pair<Int, Int>? {
        if (width <= 0 || height <= 0) return null
        if (maxWidth == null || maxWidth >= width) return Pair(width, height)
        if (maxWidth <= 0) return null
        val scaledHeight = Math.round(height.toDouble() * maxWidth / width).toInt().coerceAtLeast(1)
        return Pair(maxWidth, scaledHeight)
    }
}
