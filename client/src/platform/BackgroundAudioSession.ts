import { BackgroundAudio } from './BackgroundAudio';
import type { PlaybackContext } from './BackgroundAudio';
import { normalizePosition, shouldSendPosition } from './backgroundAudioUtils';
import { appendPlaybackSessionId } from '../util/PlaybackSessionIdUtil';
import { currentPlaybackSessionId } from '../util/PlaybackSessionRegistry';

/**
 * 視聴画面が使う、バックグラウンド音声への登録口。
 * Web では BackgroundAudio が no-op のため何も起きない。
 */
class BackgroundAudioSession {
    private lastPositionSentAt: number | null = null;

    /** 再生中の内容をネイティブへ登録する。 */
    public setContext(context: PlaybackContext): void {
        this.lastPositionSentAt = null;
        // 背景音声も同じ論理視聴の再生セッションに含める (音声専用ストリームの診断を視聴画面へ届かせるため)
        const audioPath = appendPlaybackSessionId(context.audioPath, currentPlaybackSessionId());
        BackgroundAudio.setPlaybackContext({ ...context, audioPath, positionSec: normalizePosition(context.positionSec ?? 0) }).catch(err => console.error(err));
    }

    /** WebView プレイヤーの一時停止状態をネイティブへ渡す。 */
    public setPlaybackPaused(paused: boolean): void {
        BackgroundAudio.setPlaybackPaused({ paused }).catch(err => console.error(err));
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

    /** ネイティブが映像ストリームを止めて背景音声へ切り替えたときのリスナーを登録する。戻り値で解除する。 */
    public onAudioOnlyStarted(listener: () => void): () => void {
        return this.subscribe(() => BackgroundAudio.addListener('audioOnlyStarted', listener));
    }

    /** ネイティブが音声から映像へ戻すよう求めたときのリスナーを登録する。戻り値で解除する。 */
    public onResumeVideo(listener: (event: { positionSec?: number }) => void): () => void {
        return this.subscribe(() => BackgroundAudio.addListener('resumeVideo', listener));
    }

    /**
     * ネイティブのリスナー登録を解除関数へ包む。登録完了前に解除されたら、後から届いた handle もすぐ外す。
     * @param register 登録処理 (BackgroundAudio.addListener の呼び出し)
     * @return () => void 解除関数
     */
    private subscribe(register: () => Promise<{ remove: () => Promise<void> }>): () => void {
        let removed = false;
        let handle: { remove: () => Promise<void> } | null = null;
        register()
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
