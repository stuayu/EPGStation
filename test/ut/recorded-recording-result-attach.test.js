'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const Model = require('../../dist/model/api/recorded/RecordedApiModel').default;

const recorded = id => ({ id, channelId: 1, startAt: id, endAt: id + 1, videoFiles: [] });
const itemUtil = {
    convertRecordedToRecordedItem: r => ({ id: r.id, channelId: r.channelId, startAt: r.startAt, endAt: r.endAt, name: `R${r.id}` }),
};
const configuration = { getConfig: () => ({ featureFlags: {} }) };
const watchHistoryDB = { findByVideoFileIds: async () => [] };

/**
 * RecordedApiModel を組み立てる。引数位置は RecordedApiModel のコンストラクタに合わせる
 * (12 番目までは使わないので undefined、13 番目が録画セッション DB)
 */
const createModel = recordingSessionDB =>
    new Model(
        {},
        {
            findAll: async () => [[recorded(1), recorded(2), recorded(3)], 3],
            findId: async () => recorded(2),
        },
        { getRecordedIndex: () => ({}) },
        itemUtil,
        configuration,
        watchHistoryDB,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        recordingSessionDB,
    );

const sessionDB = (sessions, attempts) => {
    const calls = { findByRecordedIds: [], findAttemptsBySessionIds: [] };
    return {
        calls,
        findByRecordedIds: async ids => {
            calls.findByRecordedIds.push(ids);
            return sessions;
        },
        findAttemptsBySessionIds: async ids => {
            calls.findAttemptsBySessionIds.push(ids);
            return attempts;
        },
    };
};

test('一覧の録画件数に関係なく、セッションと attempt の取得はそれぞれ 1 回だけ (N+1 にしない)', async () => {
    const db = sessionDB(
        [
            { id: 7, recordedId: 1, resultStatus: 'partial' },
            { id: 8, recordedId: 2, resultStatus: 'completed' },
        ],
        [
            { sessionId: 7, attemptNo: 1, firstDataAt: 0, endedAt: 10000, closeReason: 'transport-lost' },
            { sessionId: 7, attemptNo: 2, firstDataAt: 15000, endedAt: 20000, closeReason: null },
        ],
    );
    const result = await createModel(db).gets({ isHalfWidth: false, limit: 10, offset: 0 });
    assert.deepEqual(db.calls.findByRecordedIds, [[1, 2, 3]]);
    assert.deepEqual(db.calls.findAttemptsBySessionIds, [[7, 8]]);
    assert.deepEqual(result.records[0].recordingResult, { status: 'partial', gapSec: 5 });
    assert.deepEqual(result.records[1].recordingResult, { status: 'completed', gapSec: 0 });
});

test('セッションが無い録画には recordingResult を付けない', async () => {
    const db = sessionDB([{ id: 9, recordedId: 2, resultStatus: 'failed' }], []);
    const result = await createModel(db).gets({ isHalfWidth: false, limit: 10, offset: 0 });
    assert.equal('recordingResult' in result.records[0], false);
    assert.equal('recordingResult' in result.records[2], false);
    assert.deepEqual(result.records[1].recordingResult, { status: 'failed', gapSec: 0 });
});

test('詳細 (get) でも録画結果を付与し、セッションが無ければ付けない', async () => {
    const withSession = await createModel(sessionDB([{ id: 3, recordedId: 2, resultStatus: 'partial' }], [])).get(2, false);
    assert.deepEqual(withSession.recordingResult, { status: 'partial', gapSec: 0 });
    const noSession = await createModel(sessionDB([], [])).get(2, false);
    assert.equal('recordingResult' in noSession, false);
});

test('セッション DB が未注入でも録画一覧は従来どおり返す', async () => {
    const result = await createModel(undefined).gets({ isHalfWidth: false, limit: 10, offset: 0 });
    assert.equal(result.records.length, 3);
    assert.equal('recordingResult' in result.records[0], false);
});

test('録画結果の取得が失敗しても録画一覧は返し、付与だけ諦める', async () => {
    const db = {
        findByRecordedIds: async () => {
            throw new Error('db down');
        },
        findAttemptsBySessionIds: async () => [],
    };
    const originalError = console.error;
    console.error = () => {};
    try {
        const result = await createModel(db).gets({ isHalfWidth: false, limit: 10, offset: 0 });
        assert.equal(result.records.length, 3);
        assert.equal('recordingResult' in result.records[0], false);
    } finally {
        console.error = originalError;
    }
});
