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

test('balanced は TS の前方を 1.5 秒以上残し HLS の目標遅延を 1.8 秒にする', () => {
    assert.deepEqual(getMpegtsLiveBufferConfig('balanced'), {
        enableWorker: true, enableStashBuffer: true, stashInitialSize: 65536,
        liveBufferLatencyChasing: true, liveBufferLatencyMinRemain: 1.5, liveBufferLatencyMaxLatency: 4,
        autoCleanupSourceBuffer: true, autoCleanupMaxBackwardDuration: 30, autoCleanupMinBackwardDuration: 15,
    });
    assert.deepEqual(getHlsLiveBufferConfig('balanced'), {
        lowLatencyMode: true, liveSyncDuration: 1.8, liveMaxLatencyDuration: 6,
        liveSyncOnStallIncrease: 0,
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
    assert.ok(tsConfigs[0].liveBufferLatencyMinRemain < tsConfigs[1].liveBufferLatencyMinRemain);
    assert.ok(tsConfigs[1].liveBufferLatencyMinRemain < getMpegtsLiveBufferConfig('auto', 1).liveBufferLatencyMinRemain);
    assert.ok(tsConfigs[1].liveBufferLatencyMaxLatency < getMpegtsLiveBufferConfig('auto', 1).liveBufferLatencyMaxLatency);
    assert.ok(tsConfigs[2].liveBufferLatencyMinRemain >= 8 && tsConfigs[2].liveBufferLatencyMinRemain <= 15);
    assert.ok(hlsConfigs[0].liveSyncDuration < hlsConfigs[1].liveSyncDuration);
    assert.ok(hlsConfigs[2].liveSyncDuration === 6);
    for (const config of hlsConfigs) assert.ok(config.liveMaxLatencyDuration > config.liveSyncDuration);
    assert.deepEqual(getHlsLiveBufferConfig('auto', 0), getHlsLiveBufferConfig('balanced'));
    assert.deepEqual(getMpegtsLiveBufferConfig('auto', 2), getMpegtsLiveBufferConfig('stable'));
});

test('ライブ巻き戻しが無効なら HLS バッファ設定を完全に維持し、有効時だけ latency recovery を無効にする', () => {
    const current = getHlsLiveBufferConfig('balanced');
    assert.deepEqual(getHlsTimeshiftBufferConfig('balanced', 0, false), current);

    const timeshift = getHlsTimeshiftBufferConfig('balanced', 0, true);
    assert.equal(timeshift.lowLatencyMode, false);
    assert.equal(timeshift.liveSyncDuration, 9);
    assert.equal(timeshift.liveMaxLatencyDuration, 1806);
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

// 実際の hls.js の mergeConfig を通し、Count / Duration 混在例外も検査する。
test('全プロファイルと巻き戻しの設定を hls.js が受理し、秒単位の遅延を使う', () => {
    const Hls = clientRequire('hls.js');
    for (const profile of ['low-latency', 'balanced', 'stable', 'auto']) {
        for (const level of [0, 1, 2]) {
            for (const timeshift of [false, true]) {
                const config = getHlsTimeshiftBufferConfig(profile, level, timeshift);
                assert.equal('liveSyncDurationCount' in config, false);
                assert.equal('liveMaxLatencyDurationCount' in config, false);
                const hls = new Hls(config);
                try {
                    assert.equal(hls.config.liveSyncDuration, config.liveSyncDuration);
                    assert.ok(config.liveMaxLatencyDuration > config.liveSyncDuration);
                    if (!timeshift) assert.ok(config.liveMaxLatencyDuration < 12);
                } finally { hls.destroy(); }
            }
        }
    }
    assert.deepEqual([0, 1, 2].map(level => getHlsLiveBufferConfig('auto', level).liveSyncDuration), [1.8, 3, 6]);
});


test('秒指定は LL-HLS の PART-HOLD-BACK を下回らず、長 GOP でも最大遅延と逆転しない', () => {
    const { getHlsSafeLiveLatencyConfig } = loaded.exports;
    const details = partHoldBack => ({ targetduration: 1, partHoldBack, partList: [{}] });
    assert.equal(getHlsSafeLiveLatencyConfig(getHlsLiveBufferConfig('low-latency'), details(1.602)).liveSyncDuration, 1.602);
    assert.equal(getHlsSafeLiveLatencyConfig(getHlsLiveBufferConfig('balanced'), details(0.801)).liveSyncDuration, 1.8);
    const long = getHlsSafeLiveLatencyConfig(getHlsLiveBufferConfig('balanced'), details(15));
    assert.equal(long.liveSyncDuration, 15);
    assert.ok(long.liveMaxLatencyDuration > long.liveSyncDuration);
    assert.equal(getHlsSafeLiveLatencyConfig(getHlsTimeshiftBufferConfig('balanced', 0, true), details(15)).liveSyncDuration, 9);
});


test('ディスク巻き戻しは3秒セグメントに対する従来の同期距離を秒換算で保つ', () => {
    assert.equal(getHlsTimeshiftBufferConfig('low-latency', 0, true).liveSyncDuration, 6);
    assert.equal(getHlsTimeshiftBufferConfig('balanced', 0, true).liveSyncDuration, 9);
    assert.equal(getHlsTimeshiftBufferConfig('stable', 0, true).liveSyncDuration, 30);
    assert.deepEqual([0, 1, 2].map(level => getHlsTimeshiftBufferConfig('auto', level, true).liveSyncDuration), [9, 18, 30]);
});


test('手書きディスクHLSも実際のTARGETDURATIONで旧Countを秒換算する', () => {
    for (const seconds of [2, 5]) {
        const config = getHlsTimeshiftBufferConfig('balanced', 0, true, seconds);
        assert.equal(config.liveSyncDuration, 3 * seconds);
        assert.equal(config.liveMaxLatencyDuration, 602 * seconds);
        assert.equal('liveSyncDurationCount' in config, false);
        const Hls = clientRequire('hls.js');
        const hls = new Hls(config);
        hls.destroy();
    }
});

test('パートなしライブは全プロファイルで TARGETDURATION の3倍を下限にする', () => {
    const { getHlsSafeLiveLatencyConfig } = loaded.exports;
    for (const profile of ['low-latency', 'balanced', 'stable', 'auto']) {
        for (const targetduration of [1, 3, 5]) {
            const config = getHlsLiveBufferConfig(profile);
            const safe = getHlsSafeLiveLatencyConfig(config, { targetduration, partHoldBack: 0 });
            assert.equal(safe.liveSyncDuration, Math.max(config.liveSyncDuration, 3 * targetduration));
            assert.equal(safe.initialLiveManifestSize, 3);
            assert.ok(safe.liveMaxLatencyDuration > safe.liveSyncDuration);
        }
    }
});

test('パートの有無と HOLD-BACK を使い LL と通常HLSの下限を選ぶ', () => {
    const { getHlsSafeLiveLatencyConfig } = loaded.exports;
    const config = getHlsLiveBufferConfig('balanced');
    assert.equal(getHlsSafeLiveLatencyConfig(config, { targetduration: 1, holdBack: 5 }).liveSyncDuration, 5);
    const ll = { targetduration: 1, partHoldBack: 0.801, partList: [{}] };
    assert.equal(getHlsSafeLiveLatencyConfig(config, ll).liveSyncDuration, 1.8);
    assert.equal(getHlsSafeLiveLatencyConfig(config, ll).initialLiveManifestSize, 1);
    assert.equal(getHlsSafeLiveLatencyConfig(config, { ...ll, partList: [] }).liveSyncDuration, 3);
    assert.equal(getHlsSafeLiveLatencyConfig(config, { ...ll, partHoldBack: 8 }).liveSyncDuration, 8);
    const rewind = getHlsTimeshiftBufferConfig('balanced', 0, true, 3);
    assert.equal(getHlsSafeLiveLatencyConfig(rewind, { targetduration: 3 }).liveMaxLatencyDuration, 1806);
    for (const targetduration of [undefined, NaN, Infinity, -1, 0]) {
        const safe = getHlsSafeLiveLatencyConfig(config, { targetduration });
        assert.equal(safe.liveSyncDuration, 1.8);
        assert.ok(Number.isFinite(safe.liveMaxLatencyDuration));
    }
});
