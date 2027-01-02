import { startHlsKeepAlive } from '../../../util/HlsKeepAlive';
import type IStreamApiModel from '@/model/api/streams/IStreamApiModel';
import { countHlsSegments } from '@/platform/nativePlayerSourceUtils';

/** アプリ内ログへ 1 行残す (AppLog.ts が登録する。未登録の環境では何もしない) */
const logApp = (level: 'debug' | 'info' | 'warn' | 'error', category: string, message: string): void => {
    (globalThis as { __epgsAppLog?: (l: string, c: string, m: string) => void }).__epgsAppLog?.(level, category, message);
};

/**
 * Android / iOS のネイティブ HLS 配信 1 本ぶんの keep タイマーと準備待ちを扱う。
 * 配信の開始・停止 (startLiveHLS 等) は呼び出し側が行う。
 */
export default class NativeHlsSession {
    /** 配信中は 5 秒ごとに停止タイマーを延ばす */
    public static readonly KEEP_INTERVAL_MS = 5000;
    /** 完成セグメント 2 本を確認する待ち時間の上限 */
    public static readonly READY_TIMEOUT_MS = 30000;
    /** 準備待ちの確認間隔 */
    public static readonly READY_POLL_INTERVAL_MS = 300;

    private pendingWait: AbortController | null = null;
    private stopKeepAlive: (() => void) | null = null;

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
        this.stopKeepAlive = startHlsKeepAlive(this.streamApi, getStreamId, () => logApp('warn', 'keep', 'keep stream not found'), NativeHlsSession.KEEP_INTERVAL_MS);
    }

    /** keep タイマーを止める */
    public stopKeep(): void {
        this.pendingWait?.abort();
        this.stopKeepAlive?.();
        this.stopKeepAlive = null;
    }

    /**
     * Android / iOS のプレイヤーへ渡す前に完成セグメントを確認する。
     * iOS の AVPlayer は完成セグメントが 2 本以上揃うまで読み込めないことがあるため、ライブ・録画とも 2 本待つ。
     * @param streamId 配信 ID
     * @param isStale 世代が古くなったら true を返す関数。true になった時点で待ちを終える
     * @param kind 配信の種類。先に確認するプレイリストを決める (ライブは stream{id}v.m3u8、録画は stream{id}.m3u8)
     * @throws 制限時間内に準備できなかったとき
     */
    public async waitForVariantPlaylist(streamId: number, isStale: () => boolean, kind: 'live' | 'recorded' = 'live'): Promise<void> {
        this.pendingWait?.abort();
        if (isStale()) return;
        const controller = new AbortController();
        this.pendingWait = controller;
        let timedOut = false;
        const timeout = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, NativeHlsSession.READY_TIMEOUT_MS);
        let cancel!: () => void;
        const cancelled = new Promise<void>(resolve => {
            cancel = resolve;
        });
        controller.signal.addEventListener('abort', cancel, { once: true });
        let wake: (() => void) | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const readySegmentCount = 2;
        const poll = async (): Promise<void> => {
            while (!controller.signal.aborted && !isStale()) {
                // ライブは映像の変種 (v) を、録画は結合した 1 本を先に見る。音声が 1 つなら v 付き URL は存在せず、
                // 複数音声なら v 無しは EXTINF を持たない master playlist になるので、揃わなければもう一方も確認する。
                const names = [`stream${streamId}v.m3u8`, `stream${streamId}.m3u8`];
                if (kind === 'recorded') names.reverse();
                let count = await this.fetchSegmentCount(names[0], controller.signal);
                if (!controller.signal.aborted && !isStale() && count < readySegmentCount) {
                    count = await this.fetchSegmentCount(names[1], controller.signal);
                }
                if (controller.signal.aborted || isStale() || count >= readySegmentCount) return;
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

    private async fetchSegmentCount(filename: string, signal: AbortSignal): Promise<number> {
        try {
            const response = await fetch(`./streamfiles/${filename}`, { cache: 'no-store', signal });
            if (response.ok === false) return 0;

            return countHlsSegments(await response.text());
        } catch (_err) {
            return 0;
        }
    }
}
