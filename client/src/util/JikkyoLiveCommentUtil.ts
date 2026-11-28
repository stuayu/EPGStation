import type { JikkyoComment } from './JikkyoCommentClient';
import { shouldMuteCompiledComment, type CompiledCommentMuteSettings } from './CommentMuteUtil';

/** 放送時刻差、再生バッファ、手動補正からライブ実況の待機時間を求める。 */
export function getJikkyoLiveDelayMs(
    broadcastTime: { time: number; receivedAt: number } | null,
    playbackBufferDelayMs: number,
    offsetSec: unknown,
): number {
    let delay = broadcastTime === null ? 0 : broadcastTime.receivedAt - broadcastTime.time;
    delay += playbackBufferDelayMs;
    delay += (typeof offsetSec === 'number' ? offsetSec : 0) * 1000;
    if (delay < 0) return 0;
    return Math.min(delay, 60 * 1000);
}

/** コメント属性を含め、両プレイヤーで同一のミュート判定を行う。 */
export function isJikkyoCommentMuted(comment: JikkyoComment, settings: CompiledCommentMuteSettings | null): boolean {
    return settings !== null && shouldMuteCompiledComment(comment.text, settings, {
        userId: comment.userId,
        color: comment.color,
        position: comment.type,
        size: comment.size,
    });
}
