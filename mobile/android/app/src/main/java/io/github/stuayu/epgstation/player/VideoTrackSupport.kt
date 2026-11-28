package io.github.stuayu.epgstation.player

import androidx.media3.common.C
import androidx.media3.common.Tracks

/**
 * 映像トラック 1 本の再生可否を表す値。
 *
 * @param mime トラックの MIME タイプ (不明なら null)
 * @param supported ExoPlayer がこのトラックを再生できると判定しているか
 * @param selected ExoPlayer がこのトラックを選択しているか
 */
data class VideoTrackState(val mime: String?, val supported: Boolean, val selected: Boolean)

/** 映像トラックが再生できず、音声だけになっているかを判定する純粋関数。 */
object VideoTrackSupport {
    /**
     * 映像トラックが存在するのに再生に使えるものが無いかを判定する。 トラックが 1 本も無い場合 (未準備・映像なしの素材) は false とする。
     *
     * @param tracks 映像トラックの一覧
     * @return 映像があるのに、対応かつ選択済みのトラックが無いとき true
     */
    fun isVideoUnplayable(tracks: List<VideoTrackState>): Boolean {
        if (tracks.isEmpty()) return false
        return tracks.none { it.supported } || tracks.none { it.selected }
    }

    /**
     * 通知メッセージに使う MIME を返す。対応できないトラックを優先し、無ければ先頭のトラックを使う。
     *
     * @param tracks 映像トラックの一覧
     * @return MIME (不明なら null)
     */
    fun describeMime(tracks: List<VideoTrackState>): String? {
        val target = tracks.firstOrNull { !it.supported } ?: tracks.firstOrNull()
        return target?.mime
    }

    /**
     * ExoPlayer の Tracks から映像トラックの一覧を作る。
     *
     * @param tracks ExoPlayer の現在のトラック情報
     * @return 映像トラックの一覧 (映像グループが無ければ空)
     */
    fun fromTracks(tracks: Tracks): List<VideoTrackState> {
        val result = mutableListOf<VideoTrackState>()
        for (group in tracks.groups) {
            if (group.type != C.TRACK_TYPE_VIDEO) continue
            for (i in 0 until group.length) {
                result.add(
                    VideoTrackState(
                        mime = group.getTrackFormat(i).sampleMimeType,
                        supported = group.isTrackSupported(i),
                        selected = group.isTrackSelected(i),
                    )
                )
            }
        }
        return result
    }
}
