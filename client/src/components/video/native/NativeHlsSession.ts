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

    private pendingWait: AbortController | null = null;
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
        let inFlight = false;
        this.keepTimerId = window.setInterval(() => {
            const id = getStreamId();
            if (id === null || inFlight) return;
            inFlight = true;
            void this.streamApi.keep(id).catch(err => {
                logApp('warn', 'keep', `keep stream=${id} failed: ${err instanceof Error ? err.message : String(err)}`);
            }).finally(() => { inFlight = false; });
        }, NativeHlsSession.KEEP_INTERVAL_MS);
    }

    /** keep タイマーを止める */
    public stopKeep(): void {
        this.pendingWait?.abort();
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
        this.pendingWait?.abort();
        if (isStale()) return;
        const controller = new AbortController();
        this.pendingWait = controller;
        let timedOut = false;
        const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, NativeHlsSession.READY_TIMEOUT_MS);
        let cancel!: () => void;
        const cancelled = new Promise<void>(resolve => { cancel = resolve; });
        controller.signal.addEventListener('abort', cancel, { once: true });
        let wake: (() => void) | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const poll = async (): Promise<void> => {
            while (!controller.signal.aborted && !isStale()) {
                const count = await this.fetchSegmentCount(streamId, kind, controller.signal);
                if (controller.signal.aborted || isStale() || count >= 2) return;
                await new Promise<void>(resolve => {
                    wake = resolve;
                    timer = setTimeout(resolve, NativeHlsSession.READY_POLL_INTERVAL_MS);
                });
            }
        };
        try {
            // The deadline covers headers, body, and intervals, not just completed requests.
            await Promise.race([poll(), cancelled]);
            if (timedOut && !isStale()) throw new Error('HLS の準備がタイムアウトしました');
        } finally {
            clearTimeout(timeout);
            clearTimeout(timer);
            wake?.();
            controller.signal.removeEventListener('abort', cancel);
            if (this.pendingWait === controller) this.pendingWait = null;
        }
    }

    private async fetchSegmentCount(streamId: number, kind: 'live' | 'recorded', signal: AbortSignal): Promise<number> {
        try {
            const name = kind === 'live' ? `stream${streamId}v.m3u8` : `stream${streamId}.m3u8`;
            const response = await fetch(`./streamfiles/${name}`, { cache: 'no-store', signal });
            if (response.ok === false) return 0;

            return countHlsSegments(await response.text());
        } catch (_err) {
            return 0;
        }
    }
}
