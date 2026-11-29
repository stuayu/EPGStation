'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
    buildRecordedRecordingResultIndex,
    calcRecordingGapSec,
} = require('../../dist/model/api/recorded/RecordingResultIndex');

test('欠落秒数は受信断の区間を合計し、1 秒未満も切り上げて残す', () => {
    assert.equal(
        calcRecordingGapSec([
            { attemptNo: 1, firstDataAt: 0, endedAt: 10000, closeReason: 'transport-lost' },
            { attemptNo: 2, firstDataAt: 13000, endedAt: 20000, closeReason: 'transport-lost' },
            { attemptNo: 3, firstDataAt: 20500, endedAt: 30000, closeReason: null },
        ]),
        4,
    );
    assert.equal(
        calcRecordingGapSec([
            { attemptNo: 1, firstDataAt: 0, endedAt: 10000, closeReason: 'transport-lost' },
            { attemptNo: 2, firstDataAt: 10200, endedAt: 20000, closeReason: null },
        ]),
        1,
    );
});

test('受信断が無い attempt 群は欠落 0 秒、attempt が無ければ 0 秒、区間が閉じない場合は null', () => {
    assert.equal(calcRecordingGapSec([{ attemptNo: 1, firstDataAt: 0, endedAt: 10000, closeReason: null }]), 0);
    assert.equal(calcRecordingGapSec([]), 0);
    assert.equal(
        calcRecordingGapSec([
            { attemptNo: 1, firstDataAt: 0, endedAt: 10000, closeReason: 'transport-lost' },
            { attemptNo: 2, firstDataAt: null, endedAt: 20000, closeReason: 'error' },
            { attemptNo: 3, firstDataAt: null, endedAt: null, closeReason: null },
        ]),
        null,
    );
});

test('索引は録画 ID ごとに status と欠落秒数を持ち、attempt は attemptNo 順に解釈する', () => {
    const index = buildRecordedRecordingResultIndex(
        [
            { id: 1, recordedId: 10, resultStatus: 'partial' },
            { id: 2, recordedId: 11, resultStatus: 'completed' },
        ],
        [
            // 順序が崩れて渡されても attemptNo 順で区間を作る
            { sessionId: 1, attemptNo: 2, firstDataAt: 13000, endedAt: 20000, closeReason: null },
            { sessionId: 1, attemptNo: 1, firstDataAt: 0, endedAt: 10000, closeReason: 'transport-lost' },
            { sessionId: 2, attemptNo: 1, firstDataAt: 0, endedAt: 30000, closeReason: null },
        ],
    );
    assert.deepEqual(index.get(10), { status: 'partial', gapSec: 3 });
    assert.deepEqual(index.get(11), { status: 'completed', gapSec: 0 });
    assert.equal(index.size, 2);
});

test('セッションが無い録画は索引に入らず、結果未確定のセッションしか無い録画も入らない', () => {
    const index = buildRecordedRecordingResultIndex(
        [{ id: 5, recordedId: 20, resultStatus: null }],
        [{ sessionId: 5, attemptNo: 1, firstDataAt: 0, endedAt: 10, closeReason: null }],
    );
    assert.equal(index.has(20), false);
    assert.equal(index.has(99), false);
    assert.equal(index.size, 0);
});

test('同じ録画に複数セッションがあるときは結果が確定した最新 (ID 最大) を採る', () => {
    const index = buildRecordedRecordingResultIndex(
        [
            { id: 1, recordedId: 30, resultStatus: 'failed' },
            { id: 3, recordedId: 30, resultStatus: 'completed' },
            { id: 4, recordedId: 30, resultStatus: null },
        ],
        [
            { sessionId: 1, attemptNo: 1, firstDataAt: null, endedAt: 5, closeReason: 'error' },
            { sessionId: 3, attemptNo: 1, firstDataAt: 0, endedAt: 10, closeReason: null },
        ],
    );
    assert.deepEqual(index.get(30), { status: 'completed', gapSec: 0 });
});
