'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createRequire } = require('node:module');
const client = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = client('typescript');
const read = file => fs.readFileSync(path.resolve(__dirname, '../../client/src', file), 'utf8');
function moduleOf(file) {
    const mod = { exports: {} };
    const js = ts.transpileModule(read(file), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
    new Function('require', 'module', 'exports', js)(client, mod, mod.exports);
    return mod.exports;
}
function view(file, name, names, deps = {}, Base = class {}) {
    const script = read(file).match(/<script[^>]*>([\s\S]*?)<\/script>/)[1];
    const tree = ts.createSourceFile('view.ts', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const cls = tree.statements.find(n => ts.isClassDeclaration(n) && n.name?.text === name);
    const methods = names.split(' ').map(id => cls.members.find(m => m.name?.getText(tree) === id).getText(tree));
    const js = ts.transpileModule(`class View extends Base { ${methods.join('\n')} } return new View();`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    return new Function('Base', ...Object.keys(deps), js)(Base, ...Object.values(deps));
}
const turn = () => new Promise(resolve => setImmediate(resolve));
const no = () => {};
test('録画 HLS の有効化期限では保留中の照会を中断し後着成功を採用しない', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { waitForRecordedHlsStream } = moduleOf('components/video/RecordedHlsSeek.ts');
    const request = Promise.withResolvers();
    let signal;
    const result = waitForRecordedHlsStream(s => { signal = s; return request.promise; }, new AbortController().signal, 100);
    const rejected = assert.rejects(result, /StreamIsNotEnabled/);
    t.mock.timers.tick(100);
    await rejected;
    assert.equal(signal.aborted, true);
    request.resolve(true);
    await turn();
});
test('録画 HLS の準備失敗は停止応答を待たず通知し配信を回収する', async () => {
    const v = view('components/video/RecordedHLSStreamingVideo.vue', 'RecordedHLSStreamingVideo', 'prepareStream');
    const stop = Promise.withResolvers();
    let calls = 0;
    Object.assign(v, { lifetime: new AbortController(), waitForEnabled: async () => { throw Error('failed'); }, videoState: { stop: () => { calls++; return stop.promise; } } });
    await assert.rejects(v.prepareStream(), /failed/);
    assert.equal(calls, 1);
    stop.resolve();
});
test('外部録画の遅延したサービス一覧は現在の録画を変更しない', async () => {
    const { reactive, watch, nextTick } = client('vue');
    const v = reactive(view('views/WatchExternalDlna.vue', 'WatchExternalDlna', 'load loadServices buildVideo onServiceChanged rebuildVideo selectedResource', {
        Watch: () => no, ...moduleOf('util/DlnaPlaybackUtil.ts'), ...moduleOf('util/ExternalDlnaParamUtil.ts'),
    }));
    const pending = Promise.withResolvers();
    const list = id => ({ services: [{ serviceId: id }, { serviceId: id + 1 }], defaultServiceId: id });
    Object.assign(v, { loadSeq: 0, videoKey: 0, serviceId: null, playMode: 'direct', $nextTick: nextTick,
        serverConfigModel: { getConfig: () => ({}) }, applyDefaultPlayback: no, playbackMenuParam: () => null,
        dlnaApiModel: { getPlaybackAvailability: async () => ({ status: 'available', resources: [{ index: 1, mimeType: 'video/mp2t' }] }),
            getServices: async (_, id) => id === 1 ? pending.promise : list(201) } });
    const unwatch = watch(() => v.serviceId, () => v.onServiceChanged());
    const load = id => { v.$route = { query: { deviceId: '1', itemId: String(id), resource: '1' } }; return v.load(); };
    const a = load(1); await turn();
    await load(2); await nextTick();
    const src = v.videoParam.src;
    assert.equal(v.videoKey, 1);
    pending.resolve(list(101)); await a; await nextTick();
    assert.equal(v.videoParam.src, src);
    assert.equal(v.serviceId, 201);
    assert.equal(v.videoKey, 1);
    unwatch();
});

test('録画音声の再接続は完了時の最新の再生意図に従う', async () => {
    for (const resume of [false, true]) {
        let select;
        const replacement = Promise.withResolvers();
        const events = [];
        const Base = class { async resumeAutomatically() { events.push('play'); } pause() { events.push('pause'); } };
        const v = view('components/video/RecordedHLSStreamingVideo.vue', 'RecordedHLSStreamingVideo', 'setupAudioTrackSwitchForRecorded inStreamLane clampStartPosition', {
            decideAudioTrackSwitch: () => 'reconnect', waitForRecordedHlsReplacement: () => replacement.promise,
        }, Base);
        Object.assign(v, { lifetime: new AbortController(), streamLane: Promise.resolve(), seekGeneration: 0,
            sourceWait: null, seekPending: false, currentAudioTrack: 'main', currentMode: 0,
            dp: { video: { playbackRate: 1 }, pause: no }, paused: () => true, getCurrentTime: () => 123, getDuration: () => 1800,
            isShowingSubtitle: () => false, setPendingPlayIntent: no, resolveStreamAudioTrack: x => x,
            setupAudioTrackSwitch: opt => { select = opt.onSelect; }, isEmbeddedAudioSwitchMode: () => false,
            videoState: { stop: async () => {}, start: async () => {} }, waitForEnabled: async () => {}, initVideoSetting: no });
        v.setupAudioTrackSwitchForRecorded();
        const switching = select('sub');
        await turn();
        v.seekResume = resume;
        replacement.resolve();
        await switching;
        assert.deepEqual(events, [resume ? 'play' : 'pause']);
    }
});

test('外部録画 A→B→A の後着と離脱後の応答は現在の表示を変更しない', async () => {
    const { reactive, nextTick } = client('vue');
    const v = reactive(view('views/WatchExternalDlna.vue', 'WatchExternalDlna', 'load loadServices buildVideo selectedResource beforeUnmount', {
        Watch: () => no, ...moduleOf('util/DlnaPlaybackUtil.ts'), ...moduleOf('util/ExternalDlnaParamUtil.ts'),
    }));
    const oldA = Promise.withResolvers();
    const pendingLeave = Promise.withResolvers();
    let countA = 0;
    Object.assign(v, { loadSeq: 0, videoKey: 0, serviceId: null, playMode: 'direct', $nextTick: nextTick,
        serverConfigModel: { getConfig: () => ({}) }, applyDefaultPlayback: no, playbackMenuParam: () => null,
        dlnaApiModel: { getPlaybackAvailability: async () => ({ status: 'available', resources: [{ index: 1, mimeType: 'video/mp2t' }] }),
            getServices: async (_, id) => {
                if (id === 1 && ++countA === 1) return oldA.promise;
                if (id === 3) return pendingLeave.promise;
                return id === 2 ? { services: [{ serviceId: 201 }], defaultServiceId: 201 }
                    : { services: [{ serviceId: 301 }, { serviceId: 302 }], defaultServiceId: 301 };
            } } });
    const load = id => { v.$route = { query: { deviceId: '1', itemId: String(id), resource: '1' } }; return v.load(); };
    const a = load(1); await turn();
    await load(2);
    assert.equal(v.serviceId, null);
    assert.deepEqual(v.services, []);
    await load(1);
    const src = v.videoParam.src;
    const key = v.videoKey;
    oldA.resolve({ services: [{ serviceId: 101 }, { serviceId: 102 }], defaultServiceId: 101 });
    await a;
    assert.equal(v.serviceId, 301);
    assert.equal(v.videoParam.src, src);
    assert.equal(v.videoKey, key);
    const leaving = load(3); await turn();
    v.beforeUnmount();
    pendingLeave.resolve({ services: [{ serviceId: 401 }, { serviceId: 402 }], defaultServiceId: 401 });
    await leaving;
    assert.equal(v.videoParam, null);
    assert.equal(v.serviceId, null);
});

test('録画音声の確認待ち中に離脱やシークがあれば再接続せず引き下がる', async () => {
    for (const interrupt of ['leave', 'seek']) {
        let select;
        const check = Promise.withResolvers();
        let stops = 0;
        const v = view('components/video/RecordedHLSStreamingVideo.vue', 'RecordedHLSStreamingVideo', 'setupAudioTrackSwitchForRecorded inStreamLane clampStartPosition', {
            decideAudioTrackSwitch: () => 'embedded', HlsAudioTrackUtil: { switchAudioTrack: () => check.promise },
        });
        Object.assign(v, { lifetime: new AbortController(), streamLane: Promise.resolve(), seekPending: false,
            pendingAudioTrack: null, currentAudioTrack: 'main', currentMode: 0, dp: {},
            setupAudioTrackSwitch: opt => { select = opt.onSelect; }, isEmbeddedAudioSwitchMode: () => true,
            videoState: { stop: async () => { stops++; } } });
        v.setupAudioTrackSwitchForRecorded();
        const switching = assert.rejects(select('sub'), /Superseded/);
        await turn();
        if (interrupt === 'leave') { v.lifetime.abort(); v.dp = null; } else v.seekPending = true;
        check.resolve(false);
        await switching;
        assert.equal(stops, 0);
        assert.equal(v.pendingAudioTrack, interrupt === 'seek' ? 'sub' : null);
    }
});

test('録画 HLS は終端ちょうどから配信を開き直さない', () => {
    const v = view('components/video/RecordedHLSStreamingVideo.vue', 'RecordedHLSStreamingVideo', 'clampStartPosition');
    v.getDuration = () => 119.8;
    assert.ok(Math.abs(v.clampStartPosition(119.8) - 116.8) < 1e-9);
    assert.equal(v.clampStartPosition(60), 60);
    v.getDuration = () => 2;
    assert.equal(v.clampStartPosition(2), 0);
    v.getDuration = () => 0;
    assert.equal(v.clampStartPosition(30), 30);
});
