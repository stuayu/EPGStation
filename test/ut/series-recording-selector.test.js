'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { selectSeriesRecordings } = require('../../dist/util/SeriesRecordingSelector');

const candidate = (recordedId, overrides = {}) => ({
    recordedId, source: 'local', playable: true, online: true,
    dropLog: { errorCnt: 0, dropCnt: 0, scramblingCnt: 0 },
    videoFiles: [{ type: 'encoded' }], ...overrides,
});

test('ドロップログに基づく品質順で並び、再生不可とオフラインを除外する', () => {
    const result = selectSeriesRecordings([
        candidate  (1, { dropLog: null }),
        candidate(2, { dropLog: { errorCnt: 0, dropCnt: 2, scramblingCnt: 0 } }),
        candidate(3, { dropLog: { errorCnt: 1, dropCnt: 0, scramblingCnt: 0 } }),
        candidate(4), candidate(5, { online: false }), candidate(6, { playable: false }),
        candidate(7, { source: 'external', dropLog: null }),
        candidate(8, { dropLog: { errorCnt: 0, dropCnt: 0, scramblingCnt: 1 } }),
    ]);
    assert.deepEqual(result.map(x => x.recordedId), [4, 7, 2, 3, 8, 1]);
    assert.deepEqual(result.map(x => x.qualityLevel), ['verified-normal', 'assumed-normal', 'drop-detected', 'scramble-detected', 'scramble-detected', 'unknown']);
    assert.ok(result.every(x => x.reasons.length > 0));
});

test('同品質では local、TS、解像度、ビットレートの順で優先し入力を変更しない', () => {
    const input = [
        candidate(1, { source: 'external', videoFiles: [{ type: 'ts' }] }),
        candidate(2, { videoFiles: [{ type: 'encoded', width: 3840, height: 2160 }] }),
        candidate(3, { videoFiles: [{ type: 'ts', width: 1920, height: 1080, bitRate: 100 }] }),
        candidate(4, { videoFiles: [{ type: 'ts', width: 1920, height: 1080, bitRate: 200 }] }),
        candidate(5, { videoFiles: [{ type: 'ts', width: 1280, height: 720, bitRate: 1000 }] }),
    ];
    const before = JSON.stringify(input);
    const result = selectSeriesRecordings(input);
    assert.deepEqual(result.map(x => x.recordedId), [4, 3, 5, 2, 1]);
    assert.equal(JSON.stringify(input), before);
    assert.ok(result[0].reasons.includes('オリジナル TS'));
});

test('ファイルの無い候補は再生できず、空入力は空配列になる', () => {
    assert.deepEqual(selectSeriesRecordings([candidate(1, { videoFiles: [] })]), []);
    assert.deepEqual(selectSeriesRecordings([]), []);
});
