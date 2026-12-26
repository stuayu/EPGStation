/**
 * 録画開始のリトライ方針。
 *
 * 録画開始が失敗する理由は性質の違う 2 つがある。
 *
 * - **番組がまだ始まっていない** (`waitingForEvent`):
 *   legacy の program stream は EIT[p/f] で対象の event_id が現在番組になるまでデータを流さない。
 *   service stream の境界待ちは TS 到着後に同一セッションで行う。
 *   これは異常ではなく待つべき状態なので、長時間 (既定 3 時間) 待てるようにする。
 * - **チューナーが開けない・ソケット断など** (`error`):
 *   こちらは復旧しない可能性があるため、従来どおり回数で見切る。
 *
 * 両者を同じ回数で数えると、延長待ちがエラー用の回数を食い潰して
 * 「まだ始まっていないだけ」の番組を諦めてしまうため分けている。
 */

export type RecordingRetryReason = 'waitingForEvent' | 'error';
export type StartFailureKind = 'no-first-ts' | 'stream-closed' | 'no-data-after-pipe' | 'end-at-passed';

/** 録画開始前の失敗を待機継続と伝送異常に分類する */
export const classifyStartFailure = (kind: StartFailureKind, legacyProgramStream: boolean): RecordingRetryReason => {
    if (kind === 'end-at-passed' || legacyProgramStream) return 'waitingForEvent';
    return 'error';
};

export interface RecordingRetryConfig {
    // 番組開始を待つ上限 (ms)
    startWaitLimitMs: number;
    // 開始待ち中の再試行間隔 (ms)
    startWaitIntervalMs: number;
    // ストリーム開始後、最初のデータを待つ時間 (ms)。これを超えると「まだ始まっていない」と判断する
    firstDataTimeoutMs: number;
    // エラー時、短い間隔で再試行する回数と間隔 (一時的な失敗の救済)
    errorFastRetryCount: number;
    errorFastRetryIntervalMs: number;
    // エラー時、上記の後に長い間隔で再試行する回数と間隔
    errorRetryCount: number;
    errorRetryIntervalMs: number;
    connectTimeoutMs: number;
    tunerBusyGraceMs: number;
    tunerBusyRetryIntervalMs: number;
}

export interface FirstDataWaitTimeoutInput {
    eventId: number | null;
    reserveEndAt: number;
    now: number;
    config: RecordingRetryConfig;
    // programId 予約でも service stream を使う場合は transport 異常を短時間で切り分ける
    serviceStream?: boolean;
}

export const DEFAULT_RECORDING_RETRY_CONFIG: Readonly<RecordingRetryConfig> = Object.freeze({
    // 野球中継の延長などを見込んで既定 3 時間まで待つ
    startWaitLimitMs: 3 * 60 * 60 * 1000,
    startWaitIntervalMs: 60 * 1000,
    firstDataTimeoutMs: 5 * 1000,
    errorFastRetryCount: 3,
    errorFastRetryIntervalMs: 5 * 1000,
    errorRetryCount: 27,
    errorRetryIntervalMs: 60 * 1000,
    // 0 は接続待ちに期限を設けない。未指定の環境は従来どおりの挙動にする
    connectTimeoutMs: 0,
    // 未指定は前番組の終了マージン中の短周期再試行に上限を設けない
    tunerBusyGraceMs: Infinity,
    tunerBusyRetryIntervalMs: 2_000,
});

const clamp = (value: unknown, fallback: number, min: number, max: number): number => {
    if (typeof value !== 'number' || Number.isFinite(value) === false) return fallback;
    return Math.min(Math.max(value, min), max);
};

/**
 * 設定値を解釈する。未指定・範囲外は既定値へ丸める
 * @param value: unknown config.yml の recording 設定
 * @return RecordingRetryConfig
 */
export const resolveRecordingRetryConfig = (value: unknown): RecordingRetryConfig => {
    const source = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
    const d = DEFAULT_RECORDING_RETRY_CONFIG;
    return {
        // 0 を指定すると「待たない」= 従来相当の挙動になる
        startWaitLimitMs: clamp(source.startWaitLimitMs, d.startWaitLimitMs, 0, 24 * 60 * 60 * 1000),
        startWaitIntervalMs: clamp(source.startWaitIntervalMs, d.startWaitIntervalMs, 1000, 60 * 60 * 1000),
        firstDataTimeoutMs: clamp(source.firstDataTimeoutMs, d.firstDataTimeoutMs, 1000, 10 * 60 * 1000),
        errorFastRetryCount: clamp(source.errorFastRetryCount, d.errorFastRetryCount, 0, 100),
        errorFastRetryIntervalMs: clamp(
            source.errorFastRetryIntervalMs,
            d.errorFastRetryIntervalMs,
            1000,
            60 * 60 * 1000,
        ),
        connectTimeoutMs: clamp(source.connectTimeoutMs, d.connectTimeoutMs, 1000, 60_000),
        tunerBusyGraceMs: clamp(source.tunerBusyGraceMs, d.tunerBusyGraceMs, 0, 600_000),
        tunerBusyRetryIntervalMs: clamp(source.tunerBusyRetryIntervalMs, d.tunerBusyRetryIntervalMs, 500, 60_000),
        errorRetryCount: clamp(source.errorRetryCount, d.errorRetryCount, 0, 1000),
        errorRetryIntervalMs: clamp(source.errorRetryIntervalMs, d.errorRetryIntervalMs, 1000, 60 * 60 * 1000),
    };
};

/**
 * ストリームから最初のデータを待つ時間を決める。
 * legacy の program stream は対象 event_id までデータを止めるため長く保持するが、
 * service stream は TS 未到着を transport 異常として firstDataTimeoutMs で判定する。
 * startWaitLimitMs や予約終了時刻までの残り時間が短い場合でも、
 * programId 予約は firstDataTimeoutMs を下限として待つ。
 * @param input: FirstDataWaitTimeoutInput
 * @return number 待ち時間 (ms)
 */
export const getFirstDataWaitTimeoutMs = (input: FirstDataWaitTimeoutInput): number => {
    if (input.eventId === null || input.serviceStream === true) {
        return input.config.firstDataTimeoutMs;
    }

    return Math.max(
        input.config.firstDataTimeoutMs,
        Math.min(input.config.startWaitLimitMs, input.reserveEndAt - input.now),
    );
};

export interface RetryDecisionInput {
    // 直前の失敗の理由
    reason: RecordingRetryReason;
    // これまでのエラー起因の再試行回数
    errorRetryCount: number;
    // 番組開始を待ち始めてからの経過時間 (ms)
    waitedMs: number;
    config: RecordingRetryConfig;
    /** Mirakurun が 503 を返したとき、開始前または planner がマージン重複を示すなら短周期で再試行 */
    backendUnavailable?: boolean;
    /** 予約開始時刻 (ms) */
    reserveStartAt?: number;
    /** 現在時刻 (ms)。backendUnavailable 判定に使う */
    now?: number;
    /** planner が前番組の終了マージンと重複中と判定した場合 */
    marginOverlap?: boolean;
    /** 録画可能な期限 (終了時刻 + margin) */
    deadlineAt?: number;
}

export interface RetryDecision {
    // 再試行するか
    retry: boolean;
    // 次の試行までの待ち時間 (ms)
    delayMs: number;
}

/**
 * 次に再試行するかどうかと、その待ち時間を決める
 * @param input: RetryDecisionInput
 * @return RetryDecision
 */
export const decideRecordingRetry = (input: RetryDecisionInput): RetryDecision => {
    const config = input.config;
    const remaining =
        input.deadlineAt !== undefined && input.now !== undefined ? input.deadlineAt - input.now : Infinity;
    if (remaining <= 0 || Number.isNaN(remaining)) return { retry: false, delayMs: 0 };
    const retry = (delayMs: number): RetryDecision => ({
        retry: true,
        delayMs: Math.min(delayMs, remaining),
    });

    // 予約開始前の張り付き中、または前番組の終了マージン中に Mirakurun が
    // 503 を返すのは一時的な tuner 占有。長い通常リトライを使わず短く確認する。
    if (
        input.backendUnavailable === true &&
        input.reserveStartAt !== undefined &&
        input.now !== undefined &&
        (input.now < input.reserveStartAt ||
            (input.marginOverlap === true && input.now - input.reserveStartAt < config.tunerBusyGraceMs))
    ) {
        return retry(config.tunerBusyRetryIntervalMs);
    }

    if (input.reason === 'waitingForEvent') {
        // 番組がまだ始まっていないだけなので、上限まで待ち続ける
        if (input.waitedMs >= config.startWaitLimitMs) return { retry: false, delayMs: 0 };

        // 上限を超えない範囲で次回を刻む
        const rest = config.startWaitLimitMs - input.waitedMs;
        return retry(Math.min(config.startWaitIntervalMs, rest));
    }

    if (input.errorRetryCount < config.errorFastRetryCount) {
        return retry(config.errorFastRetryIntervalMs);
    }
    if (input.errorRetryCount < config.errorFastRetryCount + config.errorRetryCount) {
        return retry(config.errorRetryIntervalMs);
    }
    return { retry: false, delayMs: 0 };
};
