export type BackgroundAudioBitrate = 64 | 96 | 128 | 192;

export function buildAudioPath(kind: 'live' | 'recorded', id: number, audioTrack: string, bitrate: BackgroundAudioBitrate): string {
    return `/api/streams/${kind}/${id}/aac?audioTrack=${encodeURIComponent(audioTrack)}&bitrate=${bitrate}`;
}

export function normalizePosition(position: number): number {
    return Number.isFinite(position) && position > 0 ? position : 0;
}

/** 位置更新を送る最小間隔 (ミリ秒) */
export const POSITION_UPDATE_INTERVAL_MS = 5000;

/**
 * 前回の送信から十分な時間が経っていれば位置更新を送ってよい。
 */
export function shouldSendPosition(lastSentAtMs: number | null, nowMs: number): boolean {
    return lastSentAtMs === null || nowMs - lastSentAtMs >= POSITION_UPDATE_INTERVAL_MS;
}
