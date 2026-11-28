import { BackgroundAudio } from './BackgroundAudio';
import type { PlaybackContext } from './BackgroundAudio';
import { normalizePosition, shouldSendPosition } from './backgroundAudioUtils';

/**
 * 視聴画面が使う、バックグラウンド音声への登録口。
 * Web では BackgroundAudio が no-op のため何も起きない。
 */
class BackgroundAudioSession {
    private lastPositionSentAt: number | null = null;

    /** 再生中の内容をネイティブへ登録する。 */
    public setContext(context: PlaybackContext): void {
        this.lastPositionSentAt = null;
        BackgroundAudio.setPlaybackContext({ ...context, positionSec: normalizePosition(context.positionSec ?? 0) }).catch(err => console.error(err));
    }

    /** 録画の再生位置を (5 秒間隔で間引いて) 送る。 */
    public updatePosition(positionSec: number): void {
        const now = Date.now();
        if (!shouldSendPosition(this.lastPositionSentAt, now)) return;
        this.lastPositionSentAt = now;
        BackgroundAudio.updatePosition({ positionSec: normalizePosition(positionSec) }).catch(err => console.error(err));
    }

    /** 視聴画面を離れるときに登録を解除する。 */
    public clear(): void {
        this.lastPositionSentAt = null;
        BackgroundAudio.clearPlaybackContext().catch(err => console.error(err));
    }

    /** ネイティブが音声から映像へ戻すよう求めたときのリスナーを登録する。戻り値で解除する。 */
    public onResumeVideo(listener: (event: { positionSec?: number }) => void): () => void {
        let removed = false;
        let handle: { remove: () => Promise<void> } | null = null;
        BackgroundAudio.addListener('resumeVideo', listener)
            .then(h => {
                if (removed) {
                    void h.remove();
                } else {
                    handle = h;
                }
            })
            .catch(err => console.error(err));

        return () => {
            removed = true;
            if (handle !== null) void handle.remove();
        };
    }
}

/** 視聴画面は 1 つしか同時に開かないため、モジュール単位の 1 インスタンスを共有する。 */
export default new BackgroundAudioSession();
