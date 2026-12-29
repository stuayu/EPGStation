'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createRequire } = require('node:module');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/util/LiveBufferProfileUtil.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
const {
    getMpegtsLiveBufferConfig,
    getHlsLiveBufferConfig,
    getHlsTimeshiftBufferConfig,
    createAutoLiveBufferState,
    transitionAutoLiveBufferState,
} = loaded.exports;

test('balanced は従来のライブ設定と一致する', () => {
    assert.deepEqual(getMpegtsLiveBufferConfig('balanced'), {
        enableWorker: true, enableStashBuffer: true, stashInitialSize: 65536,
        liveBufferLatencyChasing: true, liveBufferLatencyMinRemain: 0.5, liveBufferLatencyMaxLatency: 2,
        autoCleanupSourceBuffer: true, autoCleanupMaxBackwardDuration: 30, autoCleanupMinBackwardDuration: 15,
    });
    assert.deepEqual(getHlsLiveBufferConfig('balanced'), {
        lowLatencyMode: true, liveSyncDurationCount: 3, liveMaxLatencyDurationCount: 10,
        maxLiveSyncPlaybackRate: 1, fragLoadingMaxRetry: 2, fragLoadingRetryDelay: 200,
        manifestLoadingMaxRetry: 2, manifestLoadingRetryDelay: 200, backBufferLength: 30,
    });
});

test('各プロファイルは固定 stash と順序付けられた追従距離を持つ', () => {
    const profiles = ['low-latency', 'balanced', 'stable'];
    const tsConfigs = profiles.map(profile => getMpegtsLiveBufferConfig(profile));
    const hlsConfigs = profiles.map(profile => getHlsLiveBufferConfig(profile));
    for (const config of tsConfigs) {
        assert.equal(config.stashInitialSize, 65536);
        assert.equal(config.enableStashBuffer, true);
        assert.ok(config.liveBufferLatencyMaxLatency > config.liveBufferLatencyMinRemain);
    }
    assert.ok(tsConfigs[0].liveBufferLatencyMaxLatency >= 1 && tsConfigs[0].liveBufferLatencyMaxLatency < tsConfigs[1].liveBufferLatencyMaxLatency);
    assert.ok(tsConfigs[2].liveBufferLatencyMinRemain >= 8 && tsConfigs[2].liveBufferLatencyMinRemain <= 15);
    assert.ok(hlsConfigs[0].liveSyncDurationCount < hlsConfigs[1].liveSyncDurationCount);
    assert.ok(hlsConfigs[2].liveSyncDurationCount >= 8 && hlsConfigs[2].liveSyncDurationCount <= 15);
    for (const config of hlsConfigs) assert.ok(config.liveMaxLatencyDurationCount > config.liveSyncDurationCount);
    assert.deepEqual(getHlsLiveBufferConfig('auto', 0), getHlsLiveBufferConfig('balanced'));
    assert.deepEqual(getMpegtsLiveBufferConfig('auto', 2), getMpegtsLiveBufferConfig('stable'));
});

test('ライブ巻き戻しが無効なら HLS バッファ設定を完全に維持し、有効時だけ latency recovery を無効にする', () => {
    const current = getHlsLiveBufferConfig('balanced');
    assert.deepEqual(getHlsTimeshiftBufferConfig('balanced', 0, false), current);

    const timeshift = getHlsTimeshiftBufferConfig('balanced', 0, true);
    assert.equal(timeshift.lowLatencyMode, false);
    assert.equal(timeshift.liveSyncDurationCount, current.liveSyncDurationCount);
    assert.equal(timeshift.liveMaxLatencyDurationCount, 602);
    assert.equal(timeshift.backBufferLength, current.backBufferLength);
});

test('auto は停滞ごとに上限まで一段上げ、10分間の無停滞ごとに一段戻す', () => {
    let state = createAutoLiveBufferState(0);
    assert.equal(state.level, 0);
    state = transitionAutoLiveBufferState(state, 'waiting', 1000);
    assert.equal(state.level, 1);
    state = transitionAutoLiveBufferState(state, 'waiting', 2000);
    state = transitionAutoLiveBufferState(state, 'waiting', 3000);
    assert.equal(state.level, 2);
    state = transitionAutoLiveBufferState(state, 'tick', 602999);
    assert.equal(state.level, 2);
    state = transitionAutoLiveBufferState(state, 'tick', 603000);
    assert.equal(state.level, 1);
    state = transitionAutoLiveBufferState(state, 'tick', 603001);
    assert.equal(state.level, 1);
    state = transitionAutoLiveBufferState(state, 'tick', 1203000);
    assert.equal(state.level, 0);
    state = transitionAutoLiveBufferState(state, 'tick', 1803000);
    assert.equal(state.level, 0);
});

test('再生停止中は無停滞の回復時間に含めない', () => {
    let state = transitionAutoLiveBufferState(createAutoLiveBufferState(0), 'waiting', 1000);
    state = transitionAutoLiveBufferState(state, 'inactive', 601000);
    state = transitionAutoLiveBufferState(state, 'tick', 601001);
    assert.equal(state.level, 1);
    state = transitionAutoLiveBufferState(state, 'tick', 1201000);
    assert.equal(state.level, 0);
});
