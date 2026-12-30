import IConfigFile from '../IConfigFile';

export function resolveEpgPollingConfig(config: IConfigFile) {
    const source = config.epgPolling;
    const bounded = (value: unknown, fallback: number, min: number, max: number): number =>
        typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
            ? Math.round(value)
            : fallback;
    // 0 は「制限しない」。未指定の環境は従来どおりの挙動にする
    return {
        enabled: source?.enabled !== false,
        intervalMs: bounded(source?.intervalSec, 60, 10, 3600) * 1000,
        maxChannels: bounded(source?.maxChannels, 8, 1, 100),
        requestTimeoutMs: bounded(source?.requestTimeoutMs, 0, 1000, 120000),
        fullRequestTimeoutMs: bounded(source?.fullRequestTimeoutMs, 600000, 1000, 600000),
        silentDisconnectThreshold: bounded(source?.silentDisconnectThreshold, 2, 1, 10),
        fullRefreshRetryMs: bounded(source?.fullRefreshRetrySec, 0, 10, 3600) * 1000,
        cycleBudgetMs: bounded(source?.cycleBudgetMs, 0, 1000, 120000),
        silentStreamPollingMs: bounded(source?.silentStreamPollingSec, 0, 0, 3600) * 1000,
        periodicRefreshStartHour: bounded(source?.periodicRefreshStartHour, 0, 0, 23),
        periodicRefreshEndHour: bounded(source?.periodicRefreshEndHour, 0, 0, 23),
        periodicRefreshWeekdays:
            Array.isArray(source?.periodicRefreshWeekdays) &&
            source.periodicRefreshWeekdays.every(day => Number.isInteger(day) && day >= 0 && day <= 6)
                ? [...new Set(source.periodicRefreshWeekdays)]
                : [0, 1, 2, 3, 4, 5, 6],
        periodicQuietBeforeRecordingMs: bounded(source?.periodicQuietBeforeRecordingSec, 0, 0, 3600) * 1000,
    };
}

/** 定期全件取得の実行窓。日本時間固定。日跨ぎは窓の開始曜日で判定する。 */
export function isPeriodicRefreshWindowOpen(now: number, config: ReturnType<typeof resolveEpgPollingConfig>): boolean {
    if (!Number.isFinite(now)) return false;
    const jst = new Date(now + 9 * 3600000);
    const hour = jst.getUTCHours();
    let day = jst.getUTCDay();
    const start = config.periodicRefreshStartHour;
    const end = config.periodicRefreshEndHour;
    if (start < end && (hour < start || hour >= end)) return false;
    if (start > end) {
        if (hour >= end && hour < start) return false;
        if (hour < end) day = (day + 6) % 7;
    }
    return config.periodicRefreshWeekdays.includes(day);
}
