'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createRequire } = require('node:module');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/util/PlaybackFreezeRecoveryUtil.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
const {
    canRecoverPlaybackFreeze,
    createPlaybackFreezeRecoveryState,
    decidePlaybackFreezeRecovery,
    PLAYBACK_FREEZE_EPISODE_MS,
} = loaded.exports;

test('固まりの復旧は録画・ライブの配信だけを対象にする', () => {
    for (const type of ['LiveHLS', 'LiveMpegTs', 'RecordedHLS', 'RecordedStreaming']) {
        assert.equal(canRecoverPlaybackFreeze(type), true, type);
    }
    for (const type of ['Normal', 'OfflineHLS', 'OfflineOriginalMpeg2', 'OfflineOriginalHevc']) {
        assert.equal(canRecoverPlaybackFreeze(type), false, type);
    }
});

test('buffered-freeze は最初に微小シークを試し、次からは同一画質の作り直しに移る', () => {
    const first = decidePlaybackFreezeRecovery('buffered-freeze', createPlaybackFreezeRecoveryState(), 1_000);
    assert.equal(first.action, 'nudge');
    assert.equal(first.state.recoveries, 1);
    assert.equal(first.state.nudged, true);

    const second = decidePlaybackFreezeRecovery('buffered-freeze', first.state, 7_000);
    assert.equal(second.action, 'reload');
    assert.equal(second.state.recoveries, 2);
});

test('video-frozen は微小シークを挟まず、最初から同一画質の作り直しを行う', () => {
    const decision = decidePlaybackFreezeRecovery('video-frozen', createPlaybackFreezeRecoveryState(), 1_000);

    assert.equal(decision.action, 'reload');
    assert.equal(decision.state.nudged, false);
});

test('同じエピソードで 3 回復旧しても直らなければ 4 回目は give-up になる', () => {
    let state = createPlaybackFreezeRecoveryState();
    const actions = [];
    for (const [kind, now] of [
        ['buffered-freeze', 0],
        ['buffered-freeze', 10_000],
        ['video-frozen', 20_000],
        ['buffered-freeze', 30_000],
    ]) {
        const decision = decidePlaybackFreezeRecovery(kind, state, now);
        actions.push(decision.action);
        state = decision.state;
    }

    assert.deepEqual(actions, ['nudge', 'reload', 'reload', 'give-up']);
});

test('エピソードの時間を過ぎて正常に再生できていたら、次の固まりは数え直す', () => {
    const last = decidePlaybackFreezeRecovery('video-frozen', createPlaybackFreezeRecoveryState(), 0);
    const next = decidePlaybackFreezeRecovery('buffered-freeze', last.state, PLAYBACK_FREEZE_EPISODE_MS + 1);

    assert.equal(next.action, 'nudge');
    assert.equal(next.state.recoveries, 1);
});

test('エピソード内の固まりは、時間を空けずに続いても同じ一件として数える', () => {
    const last = decidePlaybackFreezeRecovery('video-frozen', createPlaybackFreezeRecoveryState(), 0);
    const next = decidePlaybackFreezeRecovery('video-frozen', last.state, PLAYBACK_FREEZE_EPISODE_MS - 1);

    assert.equal(next.action, 'reload');
    assert.equal(next.state.recoveries, 2);
});
