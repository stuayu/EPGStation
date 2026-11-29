'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { selectSeriesRecordings } = require('../../dist/util/SeriesRecordingSelector');

const candidate = (recordedId, overrides = {}) => ({
    recordedId, source: 'local', playable: true, online: true,
    qualityLevel: 'verified-normal',
    videoFiles: [{ type: 'encoded' }], ...overrides,
});

test('評価済み品質順で並び、再生不可とオフラインを除外する', () => {
    const result = selectSeriesRecordings([
        candidate(1, { qualityLevel: 'unknown' }),
        candidate(2, { qualityLevel: 'drop-detected' }),
        candidate(3, { qualityLevel: 'scramble-detected' }),
        candidate(4), candidate(5, { online: false }), candidate(6, { playable: false }),
        candidate(7, { source: 'external', qualityLevel: 'assumed-normal' }),
        candidate(8, { qualityLevel: 'incomplete' }),
    ]);
    assert.deepEqual(result.map(x => x.recordedId), [4, 7, 2, 3, 8, 1]);
    assert.deepEqual(result.map(x => x.qualityLevel), ['verified-normal', 'assumed-normal', 'drop-detected', 'scramble-detected', 'incomplete', 'unknown']);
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

test('品質は検証済み正常 > 正常相当 > Drop > スクランブル > 欠落 > 品質不明 の順で、保存元より優先する', () => {
    const result = selectSeriesRecordings([
        candidate(1, { qualityLevel: 'unknown', source: 'local' }),
        candidate(2, { qualityLevel: 'incomplete', source: 'local' }),
        candidate(3, { qualityLevel: 'scramble-detected', source: 'local' }),
        candidate(4, { qualityLevel: 'drop-detected', source: 'local' }),
        candidate(5, { qualityLevel: 'assumed-normal', source: 'local' }),
        candidate(6, { qualityLevel: 'verified-normal', source: 'external' }),
    ]);
    assert.deepEqual(result.map(x => x.qualityLevel), ['verified-normal', 'assumed-normal', 'drop-detected', 'scramble-detected', 'incomplete', 'unknown']);
    assert.deepEqual(result.map(x => x.recordedId), [6, 5, 4, 3, 2, 1]);
});

test('正常相当は検証済み正常より下に並ぶ (同じ保存元でも)', () => {
    const result = selectSeriesRecordings([
        candidate(1, { qualityLevel: 'assumed-normal', videoFiles: [{ type: 'ts', width: 3840, height: 2160, bitRate: 99999 }] }),
        candidate(2, { qualityLevel: 'verified-normal', videoFiles: [{ type: 'encoded' }] }),
    ]);
    assert.deepEqual(result.map(x => x.recordedId), [2, 1]);
});

test('外部録画の品質不明はローカルの正常相当より上に来ない', () => {
    const result = selectSeriesRecordings([
        candidate(1, { source: 'external', qualityLevel: 'unknown', videoFiles: [{ type: 'ts', width: 3840, height: 2160 }] }),
        candidate(2, { source: 'local', qualityLevel: 'assumed-normal' }),
    ]);
    assert.deepEqual(result.map(x => x.recordedId), [2, 1]);
    assert.equal(result[1].reasons[0], '品質不明');
});

test('保存先オフラインと再生不能な検証済み正常は選ばず、再生できる正常相当を選ぶ', () => {
    const result = selectSeriesRecordings([
        candidate(1, { qualityLevel: 'verified-normal', online: false }),
        candidate(2, { qualityLevel: 'verified-normal', playable: false }),
        candidate(3, { qualityLevel: 'assumed-normal' }),
    ]);
    assert.deepEqual(result.map(x => x.recordedId), [3]);
    assert.deepEqual(selectSeriesRecordings([candidate(1, { qualityLevel: 'verified-normal', online: false })]), []);
});

test('検証済み正常と正常相当は選別理由の文言で区別できる', () => {
    const [verified, assumed] = selectSeriesRecordings([
        candidate(1, { qualityLevel: 'assumed-normal' }),
        candidate(2, { qualityLevel: 'verified-normal' }),
    ]);
    assert.equal(verified.recordedId, 2);
    assert.equal(verified.reasons[0], 'ドロップログに異常なし');
    assert.equal(assumed.reasons[0], '異常情報なし');
});
