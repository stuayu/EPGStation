package io.github.stuayu.epgstation.share

/** 共有用の一時ファイルを掃除する期限判定。 */
object ShareCacheCleanup {
    /** 一時ファイルを残す期間 (24 時間)。 */
    const val MAX_AGE_MS: Long = 24L * 60 * 60 * 1000

    /**
     * 期限切れかを判定する。期間ちょうどは残し、それより古いものだけ削除対象にする。
     *
     * @param lastModifiedMs 最終更新時刻 (エポックミリ秒)
     * @param nowMs 現在時刻 (エポックミリ秒)
     * @return 24 時間より古ければ true
     */
    fun isExpired(lastModifiedMs: Long, nowMs: Long): Boolean {
        return nowMs - lastModifiedMs > MAX_AGE_MS
    }
}
