'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
clientRequire('reflect-metadata');
const ts = clientRequire('typescript');

function loadState(recordedApi) {
    const sourcePath = path.resolve(__dirname, '../../client/src/model/state/recorded/detail/RecordedDetailState.ts');
    const source = fs.readFileSync(sourcePath, 'utf8');
    const outputText = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const stateModule = { exports: {} };
    const modules = {
        inversify: clientRequire('inversify'),
        '../../../../util/UaUtil': {},
        '../../../../util/Util': { getSubDirectory: () => '' },
        '../../../../util/MediaToken': { withMediaToken: value => value },
        '../IRecordedUtil': {
            default: { convertRecordedItemToDisplayData: item => (item === null ? null : { recordedItem: item }) },
        },
        './IRecordedDetailState': {},
    };
    const requireFromState = id => {
        if (Object.hasOwn(modules, id)) return modules[id];
        if (id === 'reflect-metadata') return clientRequire(id);
        throw new Error(`Unexpected RecordedDetailState import: ${id}`);
    };
    new Function('require', 'module', 'exports', outputText)(requireFromState, stateModule, stateModule.exports);
    return new stateModule.exports.default(
        recordedApi,
        modules['../IRecordedUtil'].default,
        { getConfig: () => null },
        { getSavedValue: () => ({}) },
    );
}

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

const sessions = label => ({ sessions: [{ attempts: [], label }] });

test('新しい録画への遷移後に古い録画応答が詳細とセッションを上書きしない', async () => {
    const recordedReplies = new Map([
        [1, deferred()],
        [2, deferred()],
    ]);
    const sessionReplies = new Map([
        [1, deferred()],
        [2, deferred()],
    ]);
    const apiCalls = [];
    const state = loadState({
        get: id => {
            apiCalls.push(['recorded', id]);
            return recordedReplies.get(id).promise;
        },
        getRecordingSessions: id => {
            apiCalls.push(['sessions', id]);
            return sessionReplies.get(id).promise;
        },
    });

    const oldFetch = state.fetchData(1, false);
    const newFetch = state.fetchData(2, false);
    recordedReplies.get(2).resolve({ id: 2, name: '新しい録画' });
    await new Promise(resolve => setImmediate(resolve));
    sessionReplies.get(2).resolve(sessions('新しい録画'));
    await newFetch;
    recordedReplies.get(1).resolve({ id: 1, name: '古い録画' });
    await new Promise(resolve => setImmediate(resolve));
    sessionReplies.get(1).resolve(sessions('古い録画'));
    await oldFetch;

    assert.equal(state.getRecorded().recordedItem.id, 2);
    assert.deepEqual(state.getRecordingSessions(), sessions('新しい録画').sessions);
    assert.deepEqual(apiCalls, [
        ['recorded', 1],
        ['recorded', 2],
        ['sessions', 2],
    ]);
});

test('画面をクリアした後に届いた応答を反映せず、セッション要求へ進まない', async () => {
    const recordedReply = deferred();
    let sessionCalls = 0;
    const state = loadState({
        get: () => recordedReply.promise,
        getRecordingSessions: async () => {
            sessionCalls++;
            return sessions('遅延');
        },
    });
    const pending = state.fetchData(1, false);
    state.clearData();
    recordedReply.resolve({ id: 1, name: '破棄済みの画面' });
    await pending;

    assert.equal(state.getRecorded(), null);
    assert.deepEqual(state.getRecordingSessions(), []);
    assert.equal(sessionCalls, 0);
});

test('同一画面の再取得は最新の録画とセッション進捗を維持する', async () => {
    const firstRecorded = deferred();
    const secondRecorded = deferred();
    const firstSessions = deferred();
    const secondSessions = deferred();
    const recordedReplies = [firstRecorded, secondRecorded];
    const sessionReplies = [firstSessions, secondSessions];
    let recordedIndex = 0;
    let sessionsIndex = 0;
    const state = loadState({
        get: () => recordedReplies[recordedIndex++].promise,
        getRecordingSessions: () => sessionReplies[sessionsIndex++].promise,
    });

    const first = state.fetchData(7, true);
    firstRecorded.resolve({ id: 7, name: '初回取得' });
    await new Promise(resolve => setImmediate(resolve));
    const refresh = state.fetchData(7, true);
    secondRecorded.resolve({ id: 7, name: '進捗更新後' });
    await new Promise(resolve => setImmediate(resolve));
    secondSessions.resolve(sessions('新しい試行'));
    await refresh;
    firstSessions.resolve(sessions('古い試行'));
    await first;

    assert.equal(state.getRecorded().recordedItem.name, '進捗更新後');
    assert.deepEqual(state.getRecordingSessions(), sessions('新しい試行').sessions);
});

test('古い録画取得の例外は最新画面のエラーにしない', async () => {
    const oldReply = deferred();
    const newReply = deferred();
    const state = loadState({
        get: id => (id === 1 ? oldReply.promise : newReply.promise),
        getRecordingSessions: async id => sessions(String(id)),
    });
    const old = state.fetchData(1, false);
    const current = state.fetchData(2, false);
    newReply.resolve({ id: 2, name: '表示対象' });
    await current;
    oldReply.reject(new Error('stale failure'));

    await assert.doesNotReject(old);
    assert.equal(state.getRecorded().recordedItem.id, 2);
});
