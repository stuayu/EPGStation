package io.github.stuayu.epgstation

/** IO 系の再接続を試みる最大回数。 */
const val AUDIO_RETRY_MAX_ATTEMPTS = 5

/** ライブの一時停止からの再開で、最新位置へ追いつく停止時間の下限 (ミリ秒)。 */
const val LIVE_RESUME_SEEK_THRESHOLD_MS = 3000L

/** Media3 の IO 系エラーコード (ERROR_CODE_IO_*) の範囲。 */

/**
 * 再接続の試行番号 (1 始まり) に対する待ち時間 (ミリ秒) を返す。
 *
 * 1 回目 1 秒、2 回目 2 秒、以後 4 秒、8 秒、16 秒と倍になる。上限回数を超えたら null。
 *
 * @param attempt 何回目の再接続か (1 以上)
 * @return 待ち時間 (ミリ秒)。試行を打ち切るべきなら null
 */
fun audioRetryDelayMs(attempt: Int): Long? {
    if (attempt < 1 || attempt > AUDIO_RETRY_MAX_ATTEMPTS) return null
    return 1000L shl (attempt - 1)
}

/**
 * Media3 のエラーコードが IO 系 (ネットワーク切断などで再試行の価値があるもの) か判定する。
 *
 * @param errorCode PlaybackException.errorCode
 * @return IO 系なら true
 */
fun isIoPlaybackErrorCode(errorCode: Int): Boolean = errorCode in RETRYABLE_IO_ERROR_CODES

/**
 * 再試行して回復しうる Media3 の IO エラー。 2000 不明 / 2001 接続失敗 / 2002 タイムアウト / 2004 HTTP 異常 (ゲートウェイは上流失敗時に 502
 * を返す)。 2003 (Content-Type 不正)・2005〜2007 (ファイル無し・権限・平文不許可)・2008 (範囲外) は再試行しても直らない。
 */
private val RETRYABLE_IO_ERROR_CODES = setOf(2000, 2001, 2002, 2004)

/**
 * ライブ音声を一時停止から再開するとき、最新位置へ追いつくべきか判定する。
 *
 * ライブは停止中に遅延が溜まるため、一定時間を超えて止めていた場合だけ追いつく。
 *
 * @param isLive ライブ配信か
 * @param pausedMs 一時停止していた時間 (ミリ秒)
 * @return 最新位置へ seek すべきなら true
 */
fun shouldSeekToLiveEdgeOnResume(isLive: Boolean, pausedMs: Long): Boolean =
    isLive && pausedMs > LIVE_RESUME_SEEK_THRESHOLD_MS

/**
 * 音声 URL がライブ配信のものか判定する。
 *
 * ライブの音声 URL は `/api/streams/live/` を含む。クエリ文字列は見ない。
 *
 * @param url BackgroundAudioService へ渡された音声 URL
 * @return ライブなら true
 */
fun isLiveAudioUrl(url: String): Boolean = url.substringBefore('?').contains("/api/streams/live/")
