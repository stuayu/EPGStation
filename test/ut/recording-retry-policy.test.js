'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const {
    DEFAULT_RECORDING_RETRY_CONFIG,
    classifyStartFailure,
    decideRecordingRetry,
    getFirstDataWaitTimeoutMs,
    resolveRecordingRetryConfig,
} = require('../../dist/model/operator/recording/RecordingRetryPolicy');

const MINUTE = 60 * 1000;
const config = DEFAULT_RECORDING_RETRY_CONFIG;

test('開始前の伝送失敗は service で error、legacy program と endAt 超過では waitingForEvent', () => {
    for (const kind of ['no-first-ts', 'stream-closed', 'no-data-after-pipe']) {
        assert.equal(classifyStartFailure(kind, false), 'error', kind);
        assert.equal(classifyStartFailure(kind, true), 'waitingForEvent', kind);
    }
    assert.equal(classifyStartFailure('end-at-passed', false), 'waitingForEvent');
    assert.equal(classifyStartFailure('end-at-passed', true), 'waitingForEvent');
});

test('waiting for a delayed program keeps retrying up to the limit', () => {
    // 前番組が放送時刻未定で延長している間、番組はまだ始まっていない
    const decision = decideRecordingRetry({
        reason: 'waitingForEvent',
        errorRetryCount: 0,
        waitedMs: 40 * MINUTE,
        config,
    });
    assert.equal(decision.retry, true);
    assert.equal(decision.delayMs, config.startWaitIntervalMs);
});

test('503 は予約開始前ならエラー回数を使わず 2 秒後に再試行する', () => {
    assert.deepEqual(
        decideRecordingRetry({
            reason: 'error',
            errorRetryCount: 99,
            waitedMs: 0,
            config,
            backendUnavailable: true,
            reserveStartAt: 2000,
            now: 1000,
        }),
        { retry: true, delayMs: 2000 },
    );
});

test('503 は前番組の終了マージン重複中なら開始後も 2 秒後に再試行する', () => {
    assert.deepEqual(
        decideRecordingRetry({
            reason: 'error',
            errorRetryCount: 99,
            waitedMs: 0,
            config,
            backendUnavailable: true,
            reserveStartAt: 1000,
            now: 5000,
            marginOverlap: true,
        }),
        { retry: true, delayMs: 2000 },
    );
});

test('通常のエラーは 503 用の短周期再試行へ入らない', () => {
    assert.equal(
        decideRecordingRetry({
            reason: 'error',
            errorRetryCount: 0,
            waitedMs: 0,
            config,
            backendUnavailable: false,
            reserveStartAt: 2000,
            now: 1000,
        }).delayMs,
        config.errorFastRetryIntervalMs,
    );
});

test('503 でも開始後かつマージン重複なしなら通常の打ち切りを使う', () => {
    const decision = decideRecordingRetry({
        reason: 'error',
        errorRetryCount: config.errorFastRetryCount + config.errorRetryCount,
        waitedMs: 0,
        config,
        backendUnavailable: true,
        reserveStartAt: 1000,
        now: 2000,
        marginOverlap: false,
    });
    assert.deepEqual(decision, { retry: false, delayMs: 0 });
});

test('the wait is given up once the limit is reached', () => {
    const decision = decideRecordingRetry({
        reason: 'waitingForEvent',
        errorRetryCount: 0,
        waitedMs: config.startWaitLimitMs,
        config,
    });
    assert.equal(decision.retry, false);
});

test('the last wait never overshoots the limit', () => {
    // 上限まで残り 20 秒なら 20 秒だけ待つ
    const decision = decideRecordingRetry({
        reason: 'waitingForEvent',
        errorRetryCount: 0,
        waitedMs: config.startWaitLimitMs - 20000,
        config,
    });
    assert.equal(decision.delayMs, 20000);
});

test('waiting for the program does not consume the tuner error budget', () => {
    // 延長待ちを何度繰り返してもエラー回数は増えないため、
    // 実際にチューナー異常が起きたときの再試行回数が残る
    const decision = decideRecordingRetry({
        reason: 'error',
        errorRetryCount: 0,
        waitedMs: 2 * 60 * MINUTE,
        config,
    });
    assert.equal(decision.retry, true);
    assert.equal(decision.delayMs, config.errorFastRetryIntervalMs);
});

test('tuner errors retry fast a few times then slow down and finally give up', () => {
    assert.deepEqual(decideRecordingRetry({ reason: 'error', errorRetryCount: 2, waitedMs: 0, config }), {
        retry: true,
        delayMs: config.errorFastRetryIntervalMs,
    });
    assert.deepEqual(decideRecordingRetry({ reason: 'error', errorRetryCount: 3, waitedMs: 0, config }), {
        retry: true,
        delayMs: config.errorRetryIntervalMs,
    });
    const last = config.errorFastRetryCount + config.errorRetryCount;
    assert.equal(decideRecordingRetry({ reason: 'error', errorRetryCount: last - 1, waitedMs: 0, config }).retry, true);
    assert.equal(decideRecordingRetry({ reason: 'error', errorRetryCount: last, waitedMs: 0, config }).retry, false);
});

test('the default wait covers a long sports overrun', () => {
    // 従来は約 27 分で諦めていた
    assert.equal(config.startWaitLimitMs, 3 * 60 * MINUTE);
    assert.equal(
        decideRecordingRetry({ reason: 'waitingForEvent', errorRetryCount: 0, waitedMs: 90 * MINUTE, config }).retry,
        true,
    );
});

test('settings are read from config and clamped to a sane range', () => {
    const resolved = resolveRecordingRetryConfig({ startWaitLimitMs: 30 * MINUTE, startWaitIntervalMs: 30000 });
    assert.equal(resolved.startWaitLimitMs, 30 * MINUTE);
    assert.equal(resolved.startWaitIntervalMs, 30000);
    // 未指定は既定値
    assert.equal(resolved.firstDataTimeoutMs, config.firstDataTimeoutMs);

    // 範囲外・不正な値は丸める
    assert.equal(resolveRecordingRetryConfig({ startWaitLimitMs: -1 }).startWaitLimitMs, 0);
    assert.equal(
        resolveRecordingRetryConfig({ startWaitLimitMs: 999 * 60 * MINUTE }).startWaitLimitMs,
        24 * 60 * MINUTE,
    );
    assert.equal(resolveRecordingRetryConfig({ startWaitIntervalMs: 1 }).startWaitIntervalMs, 1000);
    assert.equal(
        resolveRecordingRetryConfig({ firstDataTimeoutMs: 'x' }).firstDataTimeoutMs,
        config.firstDataTimeoutMs,
    );
    assert.deepEqual(resolveRecordingRetryConfig(undefined), config);
    assert.deepEqual(resolveRecordingRetryConfig(null), config);
});

test('waiting can be disabled to get the previous behaviour', () => {
    const resolved = resolveRecordingRetryConfig({ startWaitLimitMs: 0 });
    assert.equal(
        decideRecordingRetry({ reason: 'waitingForEvent', errorRetryCount: 0, waitedMs: 0, config: resolved }).retry,
        false,
    );
});

test('programId 予約は最初のデータを開始待ち上限または予約終了まで待つ', () => {
    const now = Date.parse('2026-08-17T21:00:00+09:00');
    assert.equal(
        getFirstDataWaitTimeoutMs({
            eventId: 123,
            reserveEndAt: now + 90 * MINUTE,
            now,
            config,
        }),
        90 * MINUTE,
    );
    assert.equal(
        getFirstDataWaitTimeoutMs({
            eventId: 123,
            reserveEndAt: now + 4 * 60 * MINUTE,
            now,
            config,
        }),
        config.startWaitLimitMs,
    );
});

test('programId 予約は startWaitLimitMs が 0 でも firstDataTimeoutMs は待つ', () => {
    const now = Date.parse('2026-08-17T21:00:00+09:00');
    const zeroWaitConfig = resolveRecordingRetryConfig({ startWaitLimitMs: 0 });
    assert.equal(
        getFirstDataWaitTimeoutMs({
            eventId: 123,
            reserveEndAt: now + 90 * MINUTE,
            now,
            config: zeroWaitConfig,
        }),
        zeroWaitConfig.firstDataTimeoutMs,
    );
});

test('programId 予約は予約終了時刻を過ぎても firstDataTimeoutMs は待つ', () => {
    const now = Date.parse('2026-08-17T21:00:00+09:00');
    assert.equal(
        getFirstDataWaitTimeoutMs({
            eventId: 123,
            reserveEndAt: now,
            now,
            config,
        }),
        config.firstDataTimeoutMs,
    );
    assert.equal(
        getFirstDataWaitTimeoutMs({
            eventId: 123,
            reserveEndAt: now - MINUTE,
            now,
            config,
        }),
        config.firstDataTimeoutMs,
    );
});

test('時刻指定予約は従来どおり firstDataTimeoutMs で異常判定する', () => {
    assert.equal(
        getFirstDataWaitTimeoutMs({
            eventId: null,
            reserveEndAt: Number.MAX_SAFE_INTEGER,
            now: 0,
            config,
        }),
        config.firstDataTimeoutMs,
    );
});

test('service stream の programId 予約は TS 未到着を transport timeout として判定する', () => {
    assert.equal(
        getFirstDataWaitTimeoutMs({
            eventId: 123,
            serviceStream: true,
            reserveEndAt: Number.MAX_SAFE_INTEGER,
            now: 0,
            config,
        }),
        config.firstDataTimeoutMs,
    );
});

test('エラー再試行の上限は fast + 通常の合計になる', () => {
    const config = resolveRecordingRetryConfig({ errorFastRetryCount: 3, errorRetryCount: 27 });
    // ログに出す上限値と decideRecordingRetry の打ち切り位置が一致していること
    const limit = config.errorFastRetryCount + config.errorRetryCount;
    for (let i = 0; i < limit; i++) {
        const d = decideRecordingRetry({ reason: 'error', errorRetryCount: i, waitedMs: 0, config });
        assert.equal(d.retry, true, `${i} 回目はまだ再試行する`);
    }
    const over = decideRecordingRetry({ reason: 'error', errorRetryCount: limit, waitedMs: 0, config });
    assert.equal(over.retry, false, '上限に達したら諦める');
});

test('予約期限以後の再試行を全理由で打ち切る', () => {
    for (const reason of ['error', 'waitingForEvent']) {
        const base = { reason, errorRetryCount: 0, waitedMs: 0, config, backendUnavailable: true,
            reserveStartAt: 1000, marginOverlap: true, deadlineAt: 3000 };
        assert.deepEqual(decideRecordingRetry({ ...base, now: 3000 }), { retry: false, delayMs: 0 });
        assert.deepEqual(decideRecordingRetry({ ...base, now: 2999 }), { retry: true, delayMs: 1 });
    }
});
test('古いマージン競合は開始後猶予を超えると通常の回数制限へ戻る', () => {
    const base = { reason: 'error', errorRetryCount: 99, waitedMs: 0, backendUnavailable: true,
        config: resolveRecordingRetryConfig({ tunerBusyGraceMs: 120000 }), reserveStartAt: 1000, marginOverlap: true };
    // 猶予を指定していない環境は、従来どおり上限なく短周期で確認する
    assert.deepEqual(decideRecordingRetry({ ...base, config, now: 121000 }), { retry: true, delayMs: 2000 });
    assert.deepEqual(decideRecordingRetry({ ...base, now: 120999 }), { retry: true, delayMs: 2000 });
    assert.deepEqual(decideRecordingRetry({ ...base, now: 121000 }), { retry: false, delayMs: 0 });
    const custom = resolveRecordingRetryConfig({ tunerBusyGraceMs: 0, tunerBusyRetryIntervalMs: 500 });
    assert.deepEqual(decideRecordingRetry({ ...base, config: custom, now: 1000 }), { retry: false, delayMs: 0 });
    assert.deepEqual(decideRecordingRetry({ ...base, config: custom, now: 999 }), { retry: true, delayMs: 500 });
});
