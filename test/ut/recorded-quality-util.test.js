const { test } = require('node:test');
const assert = require('node:assert/strict');
const { evaluateRecordedQuality, SCRAMBLING_THRESHOLD, DROP_ERROR_THRESHOLD } = require('../../dist/util/RecordedQualityUtil');

const input = (dropLog = null, status = null, gapSec = null, source = 'local') => ({ dropLog, recordingResult: { status, gapSec }, source });
const log = (dropCnt = 0, errorCnt = 0, scramblingCnt = 0) => ({ dropCnt, errorCnt, scramblingCnt });

test('ログと出所に応じて正常・不明を判定し、数値を捏造しない', () => {
    assert.equal(evaluateRecordedQuality(input(log())).level, 'verified-normal');
    assert.equal(evaluateRecordedQuality(input(null, null, null, 'external')).level, 'assumed-normal');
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
