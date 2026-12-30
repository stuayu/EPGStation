/** 予約追従・放送波補完の運用パラメータ。実行時に現在の設定を解決する。 */
import IConfigFile from '../../IConfigFile';

const bounded = (value: unknown, fallback: number, min: number, max: number): number => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
        return fallback;
    }

    return Math.round(value);
};

export const resolveReservationRuntimeConfig = (config: IConfigFile) => ({
    samePriorityOrder: config.reservation?.samePriorityOrder === 'later' ? ('later' as const) : ('earlier' as const),
    tunerHandoffMaxTailLossMs: bounded(config.reservation?.tunerHandoffMaxTailLossSec, 15, 0, 60) * 1000,
    tunerHandoffEpgTimeoutMs: bounded(config.reservation?.tunerHandoffEpgTimeoutMs, 3000, 100, 5000),
    allowedHeadLossMs: bounded(config.reservation?.allowedHeadLossSec, 15, 0, 60) * 1000,
    onAirReserveWindowMs: bounded(config.reservation?.onAirReserveWindowMinutes, 15, 10, 120) * 60_000,
    broadcastStatusFallbackTtlMs: bounded(config.reservation?.broadcastStatusFallbackTtlSec, 300, 10, 3600) * 1000,
    // IPC 応答遅延を既存上限より悪化させない。
    broadcastStatusFallbackTimeoutMs: bounded(config.reservation?.broadcastStatusFallbackTimeoutMs, 3000, 100, 3000),
});
