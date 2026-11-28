package io.github.stuayu.epgstation.player

/**
 * 再生時計の通知間隔を絞る。前回通知から [intervalMs] 未満の呼び出しは false を返す。
 *
 * @param intervalMs 通知の最小間隔 (ミリ秒)
 */
class ClockThrottle(private val intervalMs: Long = DEFAULT_INTERVAL_MS) {
    private var lastEmitMs: Long? = null

    /**
     * いま通知してよいかを判定し、通知するなら時刻を記録する。 時刻が前回より戻った場合は基準を作り直し、通知してよいとみなす。
     *
     * @param nowMs 現在時刻 (ミリ秒、単調増加する値)
     * @return 通知してよいとき true
     */
    fun shouldEmit(nowMs: Long): Boolean {
        val last = lastEmitMs
        if (last != null && nowMs - last in 0 until intervalMs) return false
        lastEmitMs = nowMs
        return true
    }

    /** 次の [shouldEmit] を必ず true にする。 */
    fun reset() {
        lastEmitMs = null
    }

    companion object {
        /** 既定の通知間隔。clock イベントは 1 秒ごとにする。 */
        const val DEFAULT_INTERVAL_MS = 1000L
    }
}
