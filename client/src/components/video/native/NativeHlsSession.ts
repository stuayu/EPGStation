import type IStreamApiModel from '@/model/api/streams/IStreamApiModel';
import { countHlsSegments } from '@/platform/nativePlayerSourceUtils';

/** アプリ内ログへ 1 行残す (AppLog.ts が登録する。未登録の環境では何もしない) */
const logApp = (level: 'debug' | 'info' | 'warn' | 'error', category: string, message: string): void => {
    (globalThis as { __epgsAppLog?: (l: string, c: string, m: string) => void }).__epgsAppLog?.(level, category, message);
};


/**
 * iOS のネイティブ HLS 配信 1 本ぶんの keep タイマーと準備待ちを扱う。
 * 配信の開始・停止 (startLiveHLS 等) は呼び出し側が行う。
 */
export default class NativeHlsSession {
    /** 配信中は 5 秒ごとに停止タイマーを延ばす */
    public static readonly KEEP_INTERVAL_MS = 5000;
    /** 変種プレイリストに 2 本以上のセグメントが揃うまでの待ち時間の上限 */
    public static readonly READY_TIMEOUT_MS = 30000;
    /** 準備待ちの確認間隔 */
    public static readonly READY_POLL_INTERVAL_MS = 300;

    private keepTimerId: number | null = null;

    /**
     * @param streamApi keep を呼ぶ配信 API
     */
    constructor(private readonly streamApi: Pick<IStreamApiModel, 'keep'>) {}

    /**
     * keep タイマーを始める。タイマーごとに getStreamId で現在の配信 ID を読む (null のときは何もしない)
     * @param getStreamId 現在の配信 ID を返す関数
     */
    public startKeep(getStreamId: () => number | null): void {
        // 方式の切替で HLS を開き直したとき、前のタイマーが残って keep が二重に走らないようにする
        this.stopKeep();
        this.keepTimerId = window.setInterval(() => this.keepOnce(getStreamId), NativeHlsSession.KEEP_INTERVAL_MS);
    }

    /** keep タイマーを止める */
    public stopKeep(): void {
        if (this.keepTimerId !== null) {
            window.clearInterval(this.keepTimerId);
            this.keepTimerId = null;
        }
    }

    /**
     * iOS の AVPlayer は変種プレイリストに 2 本以上のセグメントが揃うまで読み込めないため待つ
     * @param streamId 配信 ID
     * @param isStale 世代が古くなったら true を返す関数。true になった時点で待ちを終える
     * @param kind 配信の種類。ライブは映像と音声を別のプレイリスト (stream{id}v.m3u8) へ分けるが、
     *             録画は映像と音声を 1 本にまとめた stream{id}.m3u8 だけを出す (v 付きは存在せず 404 になる)
     * @throws 制限時間内に準備できなかったとき
     */
    public async waitForVariantPlaylist(streamId: number, isStale: () => boolean, kind: 'live' | 'recorded' = 'live'): Promise<void> {
        const startedAt = Date.now();
        const deadline = startedAt + NativeHlsSession.READY_TIMEOUT_MS;
        let polls = 0;
        for (;;) {
            if (isStale() === true) {
                logApp('info', 'hls-wait', `stream=${streamId} stale after ${Date.now() - startedAt}ms polls=${polls}`);

                return;
            }
            const count = await this.fetchSegmentCount(streamId, kind);
            polls++;
            if (count >= 2) {
                logApp('info', 'hls-wait', `stream=${streamId} ready segments=${count} after ${Date.now() - startedAt}ms polls=${polls}`);

                return;
            }
            if (Date.now() >= deadline) {
                logApp('error', 'hls-wait', `stream=${streamId} timeout after ${Date.now() - startedAt}ms polls=${polls} segments=${count}`);
                throw new Error('HLS の準備がタイムアウトしました');
            }
            await new Promise<void>(resolve => {
                window.setTimeout(resolve, NativeHlsSession.READY_POLL_INTERVAL_MS);
            });
        }
    }

    private keepOnce(getStreamId: () => number | null): void {
        const streamId = getStreamId();
        if (streamId === null) return;
        this.streamApi.keep(streamId).catch(err => {
            logApp('warn', 'keep', `keep stream=${streamId} failed: ${err instanceof Error ? err.message : String(err)}`);
            console.error(err);
        });
    }

    private async fetchSegmentCount(streamId: number, kind: 'live' | 'recorded'): Promise<number> {
        try {
            const name = kind === 'live' ? `stream${streamId}v.m3u8` : `stream${streamId}.m3u8`;
            const response = await fetch(`./streamfiles/${name}`, { cache: 'no-store' });
            if (response.ok === false) return 0;

            return countHlsSegments(await response.text());
        } catch (_err) {
            return 0;
        }
    }
}
