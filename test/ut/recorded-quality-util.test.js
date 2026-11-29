const { test } = require('node:test');
const assert = require('node:assert/strict');
const { evaluateRecordedQuality, SCRAMBLING_THRESHOLD, DROP_ERROR_THRESHOLD } = require('../../dist/util/RecordedQualityUtil');

const input = (dropLog = null, status = null, gapSec = null, source = 'local') => ({ dropLog, recordingResult: { status, gapSec }, source });
const log = (dropCnt = 0, errorCnt = 0, scramblingCnt = 0) => ({ dropCnt, errorCnt, scramblingCnt });

test('ログと出所に応じて正常・不明を判定し、数値を捏造しない', () => {
    assert.equal(evaluateRecordedQuality(input(log())).level, 'verified-normal');
    // 外部録画でも根拠 (録画結果の完了・ファイル検査) が無ければ正常相当にしない。旧仕様は出所だけで assumed-normal にしていた
    assert.equal(evaluateRecordedQuality(input(null, null, null, 'external')).level, 'unknown');
    const unknown = evaluateRecordedQuality(input());
    assert.equal(unknown.level, 'unknown');
    assert.equal(unknown.counts, null);
    assert.equal(evaluateRecordedQuality(input(null, null, null, null)).level, 'unknown');
});

test('ドロップとエラーの境界および連続スクランブルの境界を判定する', () => {
    assert.equal(evaluateRecordedQuality(input(log(1))).severity, 'warning');
    assert.equal(evaluateRecordedQuality(input(log(DROP_ERROR_THRESHOLD))).severity, 'warning');
    assert.equal(evaluateRecordedQuality(input(log(0, DROP_ERROR_THRESHOLD + 1))).severity, 'error');
    assert.equal(evaluateRecordedQuality(input(log(0, 0, SCRAMBLING_THRESHOLD - 1))).level, 'verified-normal');
    assert.equal(evaluateRecordedQuality(input(log(0, 0, SCRAMBLING_THRESHOLD))).level, 'scramble-detected');
});

test('セッション結果を使い異常を組み合わせる', () => {
    assert.equal(evaluateRecordedQuality(input(null, 'partial')).level, 'incomplete');
    assert.equal(evaluateRecordedQuality(input(null, 'failed')).level, 'incomplete');
    assert.equal(evaluateRecordedQuality(input(null, 'completed', 0.1)).level, 'incomplete');
    assert.equal(evaluateRecordedQuality(input(log(), 'completed', 0)).level, 'verified-normal');
    const result = evaluateRecordedQuality(input(log(1, 0, SCRAMBLING_THRESHOLD), 'partial', 5));
    assert.equal(result.level, 'scramble-detected');
    assert.equal(result.severity, 'error');
    assert.equal(result.reasons.length, 3);
    assert.deepEqual(result.counts, { error: 0, drop: 1, scrambling: SCRAMBLING_THRESHOLD });
});

test('しきい値未満のスクランブルだけなら verified-normal (unknown にしない)', () => {
    const r = evaluateRecordedQuality({ dropLog: { errorCnt: 0, dropCnt: 0, scramblingCnt: 5 }, recordingResult: null, source: 'local' });
    assert.equal(r.level, 'verified-normal');
    assert.equal(r.severity, 'none');
});

const okInspection = (overrides = {}) => ({ fileExists: true, containerParsed: true, hasVideoOrAudio: true, durationPlausible: true, inspectedRangeClean: true, ...overrides });
const withInspection = (inspection, overrides = {}) => ({ dropLog: null, recordingResult: null, source: 'local', inspection, ...overrides });
const codes = result => result.reasons.map(reason => reason.code);
const completed = gapSec => ({ status: 'completed', gapSec });

test('正常終了でも欠落秒数が null なら正常相当にしない (0 と見なさない)', () => {
    const result = evaluateRecordedQuality({ dropLog: null, recordingResult: completed(null), source: 'local', inspection: okInspection() });
    assert.equal(result.level, 'unknown');
    assert.ok(codes(result).includes('insufficient-evidence'));
});

test('欠落 0 秒の正常終了はファイル検査が肯定のときだけ正常相当になり、検証済み正常にはならない', () => {
    const withCheck = evaluateRecordedQuality({ dropLog: null, recordingResult: completed(0), source: 'local', inspection: okInspection() });
    assert.equal(withCheck.level, 'assumed-normal');
    assert.equal(withCheck.severity, 'none');
    assert.deepEqual(codes(withCheck), ['assumed-normal']);
    assert.equal(evaluateRecordedQuality({ dropLog: null, recordingResult: completed(0), source: 'local', inspection: okInspection({ inspectedRangeClean: null }) }).level, 'assumed-normal');
    // 検査が無い場合は正常相当にせず、検査待ちとして理由を積む (既存の呼び出しは検査を渡さないので従来どおり unknown)
    const withoutCheck = evaluateRecordedQuality({ dropLog: null, recordingResult: completed(0), source: 'local' });
    assert.equal(withoutCheck.level, 'unknown');
    assert.deepEqual(codes(withoutCheck), ['unknown', 'no-drop-log', 'inspection-pending']);
});

test('録画セッションが無い旧録画・取り込み録画はファイル検査の全項目が肯定なら正常相当', () => {
    const result = evaluateRecordedQuality(withInspection(okInspection()));
    assert.equal(result.level, 'assumed-normal');
    assert.deepEqual(codes(result), ['assumed-normal']);
    assert.equal(evaluateRecordedQuality(withInspection(okInspection(), { source: 'external' })).level, 'assumed-normal');
});

test('ログも検査も録画結果も無ければ unknown で不足理由をすべて積む', () => {
    const result = evaluateRecordedQuality({ dropLog: null, recordingResult: null, source: 'local' });
    assert.equal(result.level, 'unknown');
    assert.equal(result.severity, 'none');
    assert.equal(result.counts, null);
    assert.deepEqual(codes(result), ['unknown', 'no-drop-log', 'no-session', 'inspection-pending']);
});

test('ファイル検査の否定項目は正常相当にせず判定材料不足にする', () => {
    for (const overrides of [{ fileExists: false }, { containerParsed: false }, { hasVideoOrAudio: false }, { durationPlausible: false }]) {
        const result = evaluateRecordedQuality(withInspection(okInspection(overrides)));
        assert.equal(result.level, 'unknown', JSON.stringify(overrides));
        assert.ok(codes(result).includes('insufficient-evidence'), JSON.stringify(overrides));
        assert.ok(!codes(result).includes('inspection-pending'), JSON.stringify(overrides));
    }
});

test('保存先オフラインは削除扱いにせず unknown と理由にする (検査が肯定でも正常相当にしない)', () => {
    const result = evaluateRecordedQuality({ dropLog: null, recordingResult: null, source: 'local', inspection: okInspection(), storageOffline: true });
    assert.equal(result.level, 'unknown');
    assert.deepEqual(codes(result), ['unknown', 'no-drop-log', 'no-session', 'storage-offline']);
    const withSession = evaluateRecordedQuality({ dropLog: null, recordingResult: completed(0), source: 'local', inspection: okInspection(), storageOffline: true });
    assert.equal(withSession.level, 'unknown');
    assert.ok(codes(withSession).includes('storage-offline'));
    // 保存先があっても、ドロップログが実測した正常は保存先の状態で取り消さない
    assert.equal(evaluateRecordedQuality({ dropLog: { errorCnt: 0, dropCnt: 0, scramblingCnt: 0 }, recordingResult: null, source: 'local', storageOffline: true }).level, 'verified-normal');
});

test('ファイル解析失敗は正常相当にせず解析失敗の理由を積む', () => {
    const result = evaluateRecordedQuality({ dropLog: null, recordingResult: completed(0), source: 'local', inspection: okInspection(), analysisFailed: true });
    assert.equal(result.level, 'unknown');
    assert.deepEqual(codes(result), ['unknown', 'no-drop-log', 'analysis-failed']);
    assert.notEqual(evaluateRecordedQuality(withInspection(okInspection(), { analysisFailed: false })).level, 'unknown');
});

test('欠落は検査が肯定でも incomplete を上書きしない', () => {
    assert.equal(evaluateRecordedQuality({ dropLog: null, recordingResult: completed(3), source: 'local', inspection: okInspection() }).level, 'incomplete');
    assert.equal(evaluateRecordedQuality({ dropLog: null, recordingResult: { status: 'partial', gapSec: 0 }, source: 'local', inspection: okInspection() }).level, 'incomplete');
    assert.equal(evaluateRecordedQuality({ dropLog: null, recordingResult: { status: 'failed', gapSec: 0 }, source: 'local', inspection: okInspection() }).level, 'incomplete');
});

test('スクランブルは検査が肯定でも scramble-detected で、検査範囲のデコード異常も同じ level になる', () => {
    const scrambled = evaluateRecordedQuality({ dropLog: { errorCnt: 0, dropCnt: 0, scramblingCnt: SCRAMBLING_THRESHOLD }, recordingResult: completed(0), source: 'local', inspection: okInspection() });
    assert.equal(scrambled.level, 'scramble-detected');
    assert.equal(scrambled.severity, 'error');
    const decode = evaluateRecordedQuality(withInspection(okInspection({ inspectedRangeClean: false })));
    assert.equal(decode.level, 'scramble-detected');
    assert.equal(decode.severity, 'error');
    assert.deepEqual(codes(decode), ['scramble-detected']);
    // 検査範囲の異常があれば、欠落・ドロップより先に判定する
    assert.equal(evaluateRecordedQuality({ dropLog: null, recordingResult: completed(5), source: 'local', inspection: okInspection({ inspectedRangeClean: false }) }).level, 'scramble-detected');
});

test('ドロップログの検証済み正常は検査だけでは出ず、ログが無い録画は検証済み正常にならない', () => {
    const inspectionOnly = evaluateRecordedQuality(withInspection(okInspection()));
    assert.notEqual(inspectionOnly.level, 'verified-normal');
    assert.ok(!codes(inspectionOnly).includes('verified-normal'));
    const sessionOnly = evaluateRecordedQuality({ dropLog: null, recordingResult: completed(0), source: 'local' });
    assert.notEqual(sessionOnly.level, 'verified-normal');
    assert.notEqual(sessionOnly.level, 'assumed-normal');
});

test('正常相当と検証済み正常は reasons の code で区別できる', () => {
    const verified = evaluateRecordedQuality(input(log()));
    const assumed = evaluateRecordedQuality(withInspection(okInspection()));
    assert.deepEqual(codes(verified), ['verified-normal']);
    assert.deepEqual(codes(assumed), ['assumed-normal']);
    assert.notEqual(verified.reasons[0].message, assumed.reasons[0].message);
});

test('完了していない録画結果 (canceled・gapSec 0) は録画結果の根拠にならず判定材料不足', () => {
    const result = evaluateRecordedQuality({ dropLog: null, recordingResult: { status: 'canceled', gapSec: 0 }, source: 'local', inspection: okInspection() });
    assert.equal(result.level, 'unknown');
    assert.ok(codes(result).includes('insufficient-evidence'));
});

test('判定材料の不足理由は unknown にだけ付き、各 level の reasons は重複しない', () => {
    const cases = [
        evaluateRecordedQuality(input(log())),
        evaluateRecordedQuality(withInspection(okInspection())),
        evaluateRecordedQuality({ dropLog: null, recordingResult: null, source: 'local' }),
        evaluateRecordedQuality({ dropLog: null, recordingResult: null, source: 'local', storageOffline: true, analysisFailed: true }),
    ];
    for (const result of cases) {
        assert.equal(new Set(codes(result)).size, codes(result).length, result.level);
        if (result.level !== 'unknown') assert.ok(!codes(result).some(code => ['no-drop-log', 'no-session', 'inspection-pending', 'storage-offline', 'analysis-failed', 'insufficient-evidence'].includes(code)));
    }
    assert.deepEqual(codes(cases[3]), ['unknown', 'no-drop-log', 'no-session', 'storage-offline', 'analysis-failed']);
});
