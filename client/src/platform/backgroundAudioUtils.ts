/** 音質 (kbps)。0 は原音 (bitrate を付けず、サーバが再エンコードせず -c:a copy で返す) */
export type BackgroundAudioBitrate = 0 | 64 | 96 | 128 | 192;

/**
 * 音声専用 (AAC) の URL パスを組み立てる。bitrate が 0 (原音) のときは bitrate パラメータを付けない。
 * @param kind: 'live' | 'recorded' 配信種別
 * @param id: number channelId / videoFileId
 * @param audioTrack: string 音声トラック
 * @param bitrate: BackgroundAudioBitrate 音質。0 は原音
 * @return string パス (例: /api/streams/live/1/aac?audioTrack=main)
 */
export function buildAudioPath(kind: 'live' | 'recorded', id: number, audioTrack: string, bitrate: BackgroundAudioBitrate): string {
    const base = `/api/streams/${kind}/${id}/aac?audioTrack=${encodeURIComponent(audioTrack)}`;

    return bitrate > 0 ? `${base}&bitrate=${bitrate}` : base;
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
