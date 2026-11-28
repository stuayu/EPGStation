package io.github.stuayu.epgstation.player

import androidx.media3.common.PlaybackException
import androidx.media3.common.Player

/** ExoPlayer の状態とエラーコードを WebView 向けの文字列へ写す純粋関数。 */
object PlaybackStateMapper {
    /** デコーダが無い、または初期化できないことを示すエラーコード。 */
    private val NO_DECODER_CODES =
        setOf(
            PlaybackException.ERROR_CODE_DECODER_INIT_FAILED,
            PlaybackException.ERROR_CODE_DECODER_QUERY_FAILED,
            PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED,
            PlaybackException.ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES,
        )

    /**
     * ExoPlayer の playbackState を `idle | buffering | ready | ended | error` へ写す。 エラーが残っている間は
     * playbackState に関係なく error とする。再生中かどうかは clock.playing で別に返す。
     *
     * @param playbackState ExoPlayer の `Player.STATE_*`
     * @param hasError エラー通知を受けて、まだ復帰していないか
     */
    fun mapState(playbackState: Int, hasError: Boolean): String {
        if (hasError) return "error"
        return when (playbackState) {
            Player.STATE_BUFFERING -> "buffering"
            Player.STATE_READY -> "ready"
            Player.STATE_ENDED -> "ended"
            else -> "idle"
        }
    }

    /**
     * ExoPlayer のエラーコードを `NO_DECODER | DECODE_FAILED | NETWORK | PARSE_FAILED | PLAYBACK_FAILED`
     * へ写す。
     *
     * @param errorCode `PlaybackException.ERROR_CODE_*`
     */
    fun mapErrorCode(errorCode: Int): String {
        return when {
            errorCode in NO_DECODER_CODES -> "NO_DECODER"
            errorCode == PlaybackException.ERROR_CODE_DECODING_FAILED -> "DECODE_FAILED"
            errorCode in 2000..2999 -> "NETWORK"
            errorCode in 3000..3999 -> "PARSE_FAILED"
            else -> "PLAYBACK_FAILED"
        }
    }
}
