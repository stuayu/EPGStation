/**
 * client-health (再生クライアントの観測値の申告) の送信制御。
 * 固まりの検知・復旧のたびに送ると連発するため、最低間隔を空け、待っている間は最新の値だけを持つ。
 */

/** サーバの detail と同じ形 (値は数値・真偽値・null のみ) */
export type ClientHealthDetail = Record<string, number | boolean | null>;

/** client-health を送る最低間隔 (ms) */
export const CLIENT_HEALTH_MIN_INTERVAL_MS = 10_000;

export interface ClientHealthReporter {
    /** 送りたい観測値を登録する。送信待ちがあれば最新の値で置き換える */
    request(detail: ClientHealthDetail): void;
    /** 送信間隔を満たしていれば待ちの値を返し、待ちを空にする。満たさなければ null */
    flush(now: number): ClientHealthDetail | null;
    /** 送信待ちがあるか */
    hasPending(): boolean;
}

/**
 * 送信制御を作る。
 * @param minIntervalMs: number 最低間隔 (ms)
 * @return ClientHealthReporter
 */
export function createClientHealthReporter(minIntervalMs: number = CLIENT_HEALTH_MIN_INTERVAL_MS): ClientHealthReporter {
    let pending: ClientHealthDetail | null = null;
    let lastSentAt: number | null = null;

    return {
        request(detail: ClientHealthDetail): void {
            pending = detail;
        },
        flush(now: number): ClientHealthDetail | null {
            if (pending === null) return null;
            if (lastSentAt !== null && now - lastSentAt < minIntervalMs) return null;
            lastSentAt = now;
            const detail = pending;
            pending = null;

            return detail;
        },
        hasPending(): boolean {
            return pending !== null;
        },
    };
}

/**
 * 固まり・復旧の観測値から detail を作る。取れない値は null にし、0 で代用しない。
 * @param input: 観測値
 * @return ClientHealthDetail
 */
export function buildClientHealthDetail(input: {
    stalled: boolean;
    recovered: boolean;
    stallCount: number;
    currentTime: number | null;
    bufferedAheadSec: number | null;
    readyState: number | null;
    decodedFrames: number | null;
    droppedFrames: number | null;
}): ClientHealthDetail {
    return {
        stalled: input.stalled,
        recovered: input.recovered,
        stallCount: input.stallCount,
        currentTime: finiteOrNull(input.currentTime),
        bufferedAheadSec: finiteOrNull(input.bufferedAheadSec),
        readyState: finiteOrNull(input.readyState),
        decodedFrames: finiteOrNull(input.decodedFrames),
        droppedFrames: finiteOrNull(input.droppedFrames),
    };
}

function finiteOrNull(value: number | null): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
