package io.github.stuayu.epgstation.codec

import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.os.Build

/** コーデックのプロファイルとレベルの組。 */
data class ProfileLevel(val profile: Int, val level: Int)

/**
 * 1 本のデコーダの能力。取得できない値は null にする (推測値は入れない)。 estimated は hardwareAccelerated / softwareOnly
 * を名前から推定したときに true になる。
 */
data class DecoderCapability(
    val mime: String,
    val name: String,
    val hardwareAccelerated: Boolean?,
    val softwareOnly: Boolean?,
    val estimated: Boolean,
    val maxWidth: Int?,
    val maxHeight: Int?,
    val maxFps: Double?,
    val profileLevels: List<ProfileLevel>,
)

/**
 * MediaCodecInfo から読んだ生データ。Android 型を含まないので JVM テストで組み立てられる。 hardwareAccelerated / softwareOnly の
 * API 値は API 29 未満では null。
 */
data class RawDecoderInfo(
    val mime: String,
    val name: String,
    val apiHardwareAccelerated: Boolean?,
    val apiSoftwareOnly: Boolean?,
    val maxWidth: Int?,
    val maxHeight: Int?,
    val maxFps: Double?,
    val profileLevels: List<ProfileLevel>,
)

/** 判定ロジック。Android API に依存しない純粋関数だけを置く。 */
object CodecCapabilities {
    /** 列挙対象の MIME。 */
    val TARGET_MIMES: List<String> =
        listOf("video/mpeg2", "video/avc", "video/hevc", "audio/mp4a-latm")

    /** isHardwareAccelerated / isSoftwareOnly が使える最小 API レベル。 */
    const val API_HARDWARE_FLAG_LEVEL = 29

    /** frame rate を測る基準の解像度。 */
    const val REFERENCE_WIDTH = 1920
    const val REFERENCE_HEIGHT = 1080

    /** 名前からソフトウェアコーデックと推定する接頭辞。 */
    private val SOFTWARE_NAME_PREFIXES: List<String> = listOf("OMX.google.", "c2.android.")

    /** frame rate 比較の誤差許容。 */
    private const val FPS_TOLERANCE = 0.01

    /**
     * コーデック名がソフトウェア実装の接頭辞で始まるかを返す。
     *
     * @param name MediaCodec のコーデック名
     * @return ソフトウェア実装と推定できるなら true
     */
    fun isSoftwareCodecName(name: String): Boolean {
        return SOFTWARE_NAME_PREFIXES.any { name.startsWith(it) }
    }

    /**
     * ハードウェア・ソフトウェア区分を決める。API 29 以上で API 値があればそれを使い、推定しない。 それ以外は名前から推定し estimated = true を返す。
     *
     * @param name コーデック名
     * @param sdkInt Build.VERSION.SDK_INT
     * @param apiHardwareAccelerated API の isHardwareAccelerated (取得できなければ null)
     * @param apiSoftwareOnly API の isSoftwareOnly (取得できなければ null)
     * @return 区分と推定フラグ
     */
    fun resolveFlags(
        name: String,
        sdkInt: Int,
        apiHardwareAccelerated: Boolean?,
        apiSoftwareOnly: Boolean?,
    ): Flags {
        if (sdkInt >= API_HARDWARE_FLAG_LEVEL && apiHardwareAccelerated != null) {
            return Flags(apiHardwareAccelerated, apiSoftwareOnly, false)
        }
        val software = isSoftwareCodecName(name)
        return Flags(!software, software, true)
    }

    /**
     * 生データから能力情報を組み立てる。
     *
     * @param raw MediaCodecInfo から読んだ生データ
     * @param sdkInt Build.VERSION.SDK_INT
     * @return デコーダ能力
     */
    fun toCapability(raw: RawDecoderInfo, sdkInt: Int): DecoderCapability {
        val flags = resolveFlags(raw.name, sdkInt, raw.apiHardwareAccelerated, raw.apiSoftwareOnly)
        return DecoderCapability(
            mime = raw.mime,
            name = raw.name,
            hardwareAccelerated = flags.hardwareAccelerated,
            softwareOnly = flags.softwareOnly,
            estimated = flags.estimated,
            maxWidth = raw.maxWidth,
            maxHeight = raw.maxHeight,
            maxFps = raw.maxFps,
            profileLevels = raw.profileLevels,
        )
    }

    /**
     * 指定の解像度・フレームレートを再生できるかを返す。 解像度の上限は別々に測った値の上限なので、同時に満たせる保証はない。 maxFps は 1920x1080
     * での値なので、それ以下の解像度の判定に使う。
     *
     * @param capability デコーダ能力
     * @param width 幅
     * @param height 高さ
     * @param fps フレームレート (インターレースは 29.97 など field ではなく frame の値)
     * @return 再生可能なら true、不可なら false、必要な値が取れておらず判定できないなら null
     */
    fun canPlay(capability: DecoderCapability, width: Int, height: Int, fps: Double): Boolean? {
        val maxWidth = capability.maxWidth ?: return null
        val maxHeight = capability.maxHeight ?: return null
        if (width > maxWidth || height > maxHeight) return false
        if (width > REFERENCE_WIDTH || height > REFERENCE_HEIGHT) return null
        val maxFps = capability.maxFps ?: return null
        return fps <= maxFps + FPS_TOLERANCE
    }

    /** 区分判定の結果。 */
    data class Flags(
        val hardwareAccelerated: Boolean?,
        val softwareOnly: Boolean?,
        val estimated: Boolean,
    )
}

/**
 * 端末のデコーダを列挙して能力を返す。Android API を呼ぶので JVM テストでは使わない。
 *
 * @param sdkInt Build.VERSION.SDK_INT
 * @return 対象 MIME のデコーダ一覧 (MIME の順、同じ MIME 内は列挙順)
 */
fun queryDecoders(sdkInt: Int = Build.VERSION.SDK_INT): List<DecoderCapability> {
    val codecInfos = MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos
    val result = mutableListOf<DecoderCapability>()
    for (mime in CodecCapabilities.TARGET_MIMES) {
        for (info in codecInfos) {
            if (info.isEncoder) continue
            if (info.supportedTypes.none { it.equals(mime, ignoreCase = true) }) continue
            val raw = readRawDecoderInfo(info, mime, sdkInt)
            result.add(CodecCapabilities.toCapability(raw, sdkInt))
        }
    }
    return result
}

/** MediaCodecInfo から 1 MIME 分の生データを読む。取得できない値は null のまま返す。 */
private fun readRawDecoderInfo(info: MediaCodecInfo, mime: String, sdkInt: Int): RawDecoderInfo {
    val apiHardware: Boolean? =
        if (sdkInt >= CodecCapabilities.API_HARDWARE_FLAG_LEVEL) info.isHardwareAccelerated
        else null
    val apiSoftware: Boolean? =
        if (sdkInt >= CodecCapabilities.API_HARDWARE_FLAG_LEVEL) info.isSoftwareOnly else null
    val codecCaps = info.getCapabilitiesForType(mime)
    val profileLevels = codecCaps.profileLevels.map { ProfileLevel(it.profile, it.level) }

    val video = codecCaps.videoCapabilities
    var maxWidth: Int? = null
    var maxHeight: Int? = null
    var maxFps: Double? = null
    if (video != null) {
        maxWidth = video.supportedWidths.upper
        maxHeight = video.supportedHeights.upper
        // 1920x1080 で扱えない場合は IllegalArgumentException になるため null のままにする
        val rates =
            runCatching {
                    video.getAchievableFrameRatesFor(
                        CodecCapabilities.REFERENCE_WIDTH,
                        CodecCapabilities.REFERENCE_HEIGHT,
                    )
                }
                .getOrNull()
        maxFps = rates?.upper
    }
    return RawDecoderInfo(
        mime = mime,
        name = info.name,
        apiHardwareAccelerated = apiHardware,
        apiSoftwareOnly = apiSoftware,
        maxWidth = maxWidth,
        maxHeight = maxHeight,
        maxFps = maxFps,
        profileLevels = profileLevels,
    )
}
