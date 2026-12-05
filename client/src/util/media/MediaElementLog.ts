import { logApp } from '@/platform/AppLog';

/** すでに監視を付けた <video>。同じ要素へ二重に付けない */
const attached = new WeakSet<HTMLMediaElement>();

/** 品質 (落としたフレーム) を記録する間隔 (ミリ秒) */
const QUALITY_INTERVAL_MS = 10000;

/** HTMLMediaElement の MediaError コードの名前 */
const MEDIA_ERROR_NAMES: Record<number, string> = { 1: 'ABORTED', 2: 'NETWORK', 3: 'DECODE', 4: 'SRC_NOT_SUPPORTED' };

/**
 * <video> の状態を記録する。再生の停止・待機・シーク・エラー・解像度の変化・落としたフレームなど、
 * Web (DPlayer / hls.js / mpegts.js) で映像が出ない・止まるときの手がかりを、アプリ内ログへ残す。
 * 値は状態と数値だけで、URL は含めない。
 * @param video: HTMLMediaElement | null 対象の要素 (null なら何もしない)
 * @param label: string 出所の名前 (dplayer など)
 */
export function attachMediaElementLog(video: HTMLMediaElement | null | undefined, label: string): void {
    if (video === null || video === undefined || attached.has(video)) return;
    attached.add(video);
    const describe = (): string => {
        const buffered = video.buffered;
        const ahead = buffered.length > 0 && video.currentTime >= buffered.start(0) ? Math.max(0, buffered.end(buffered.length - 1) - video.currentTime) : 0;
        const size = video instanceof HTMLVideoElement ? ` ${video.videoWidth}x${video.videoHeight}` : '';

        return `t=${video.currentTime.toFixed(2)} ready=${video.readyState} net=${video.networkState} paused=${video.paused} ahead=${ahead.toFixed(1)}s rate=${video.playbackRate}${size}`;
    };
    const events: Array<[string, 'debug' | 'info' | 'warn']> = [
        ['loadstart', 'debug'],
        ['loadedmetadata', 'info'],
        ['canplay', 'debug'],
        ['playing', 'info'],
        ['pause', 'info'],
        ['waiting', 'warn'],
        ['stalled', 'warn'],
        ['suspend', 'debug'],
        ['seeking', 'info'],
        ['seeked', 'info'],
        ['ended', 'info'],
        ['emptied', 'warn'],
        ['abort', 'warn'],
        ['ratechange', 'debug'],
        ['resize', 'info'],
    ];
    for (const [name, level] of events) video.addEventListener(name, () => logApp(level, label, `${name} ${describe()}`));
    video.addEventListener('error', () => {
        const error = video.error;
        logApp('error', label, `error code=${error?.code ?? '-'}(${MEDIA_ERROR_NAMES[error?.code ?? 0] ?? '-'}) message=${error?.message ?? '-'} ${describe()}`);
    });
    // 再生中の品質 (落としたフレーム・復号の遅れ)
    let lastDropped = 0;
    let lastTotal = 0;
    const timer = window.setInterval(() => {
        if (!video.isConnected) {
            window.clearInterval(timer);

            return;
        }
        if (video.paused || !(video instanceof HTMLVideoElement) || typeof video.getVideoPlaybackQuality !== 'function') return;
        const quality = video.getVideoPlaybackQuality();
        const dropped = quality.droppedVideoFrames - lastDropped;
        const total = quality.totalVideoFrames - lastTotal;
        lastDropped = quality.droppedVideoFrames;
        lastTotal = quality.totalVideoFrames;
        logApp(dropped > 0 && total > 0 && dropped / total > 0.1 ? 'warn' : 'debug', label, `quality dropped=${dropped}/${total} ${describe()}`);
    }, QUALITY_INTERVAL_MS);
}
