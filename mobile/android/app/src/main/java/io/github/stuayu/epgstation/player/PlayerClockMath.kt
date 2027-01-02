package io.github.stuayu.epgstation.player

import androidx.media3.common.C

/** 再生時計・シーク・再生速度の値を変換する純粋関数。 */
object PlayerClockMath {
    /** 再生速度として受け付ける上限。 */
    const val MAX_RATE = 4.0

    /** ミリ秒を秒へ変換する。負の値は 0 とする。 */
    fun toSeconds(ms: Long): Double = ms.coerceAtLeast(0L) / 1000.0

    /**
     * 総尺を秒へ変換する。ライブなどで尺が不明 (TIME_UNSET) のときは null を返す。
     *
     * @param durationMs ExoPlayer の duration
     */
    fun durationSec(durationMs: Long): Double? {
        if (durationMs == C.TIME_UNSET || durationMs < 0L) return null
        return toSeconds(durationMs)
    }

    /**
     * 窓内の位置を、読み込み開始からの位置へ直す。
     *
     * @param windowPositionMs ExoPlayer の currentPosition (窓の先頭からの位置)
     * @param windowOffsetUs Timeline.Window.positionInFirstPeriodUs (窓の先頭から消えた分)
     */
    fun periodPositionMs(windowPositionMs: Long, windowOffsetUs: Long): Long {
        return (windowPositionMs + windowOffsetUs / 1000L).coerceAtLeast(0L)
    }

    /** 先読み済みの位置から現在位置を引いた秒数。負になる場合は 0 とする。 */
    fun bufferedSec(bufferedPositionMs: Long, positionMs: Long): Double {
        return toSeconds(bufferedPositionMs - positionMs)
    }

    /** 秒をシーク用のミリ秒へ変換する。NaN と負の値は 0 とする。 */
    fun secToMs(sec: Double): Long {
        if (sec.isNaN()) return 0L
        return (sec.coerceAtLeast(0.0) * 1000.0).toLong()
    }

    /** 再生速度が有限で、0 より大きく [MAX_RATE] 以下のときだけ true。 */
    fun isValidRate(rate: Double): Boolean {
        return rate.isFinite() && rate > 0.0 && rate <= MAX_RATE
    }
}
