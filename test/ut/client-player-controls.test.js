'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createRequire } = require('node:module');

const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');

/** client/src/util の TS を CommonJS として評価する。相対 import は与えた require で解決する */
const loadUtil = (name, resolveRequire = clientRequire) => {
    const file = path.resolve(__dirname, '../../client/src/util', name);
    const source = fs.readFileSync(file, 'utf8');
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const loaded = { exports: {} };
    new Function('require', 'module', 'exports', outputText)(resolveRequire, loaded, loaded.exports);
    return loaded.exports;
};

const controls = loadUtil('PlayerControlsVisibilityUtil.ts');
const reload = loadUtil('PlayerReloadUtil.ts');
const adapter = loadUtil('NativePlaybackAdapter.ts');

// PlayerQualityOptionsUtil は ./PlaybackLabelUtil を相対 import するため、その 1 本だけを差し替える
const labelUtil = loadUtil('PlaybackLabelUtil.ts');
const qualityRequire = (id) => (id === './PlaybackLabelUtil' ? labelUtil : clientRequire(id));
const quality = loadUtil('PlayerQualityOptionsUtil.ts', qualityRequire);

test('controlsVisible の合成: 統計パネル・フォーカス保持は非表示より優先する', () => {
    const visible = (controlsVisible, statsPanelOpen, focusWithin) =>
        controls.isPlayerControlsSurfaceVisible({ controlsVisible, statsPanelOpen, focusWithin });
    assert.equal(visible(false, false, false), false);
    assert.equal(visible(true, false, false), true);
    assert.equal(visible(false, true, false), true, '統計パネルを開いている間は閉じられるよう表示を維持する');
    assert.equal(visible(false, false, true), true, 'キーボードフォーカス保持中は隠さない');
});

test('自動非表示の抑止: 利用者の操作が 1 つでもあれば抑止する', () => {
    const base = { seeking: false, keyboardFocus: false, menuOpen: false, statsPanelOpen: false, controlBarInteracting: false };
    assert.equal(controls.shouldHoldControlsVisible(base), false);
    for (const key of Object.keys(base)) {
        assert.equal(controls.shouldHoldControlsVisible({ ...base, [key]: true }), true, `${key} で抑止する`);
    }
});

test('DPlayer controller の表示状態は読めた値だけを返し、推測しない', () => {
    assert.equal(controls.readDPlayerControllerShown({ isShow: () => true }), true);
    assert.equal(controls.readDPlayerControllerShown({ isShow: () => false }), false);
    assert.equal(controls.readDPlayerControllerShown(null), null);
    assert.equal(controls.readDPlayerControllerShown({}), null);
    assert.equal(controls.readDPlayerControllerShown({ isShow: () => 'yes' }), null);
    assert.equal(controls.readDPlayerControllerShown({ isShow: () => { throw new Error('destroyed'); } }), null);
});

test('再読み込みの連打ガード: 進行中は二重に開始しない', () => {
    const gate = new reload.PlayerReloadGate();
    const first = gate.begin();
    assert.equal(typeof first, 'number');
    assert.equal(gate.begin(), null, '進行中は null');
    assert.equal(gate.isBusy(), true);
    assert.equal(gate.finish(first), true);
    assert.equal(gate.isBusy(), false);
    assert.notEqual(gate.begin(), null, '完了後は再び開始できる');
});

test('再読み込みの世代: reset 後に届いた古い完了は現在の状態を変えない', () => {
    const gate = new reload.PlayerReloadGate();
    const old = gate.begin();
    gate.reset();
    assert.equal(gate.isBusy(), false, '配信対象が変わったら進行中の表示を解除する');
    assert.equal(gate.finish(old), false, '古い世代の完了は無視する');
    const next = gate.begin();
    assert.notEqual(next, null);
    assert.equal(gate.finish(old), false, '古い世代で新しい読み直しを解除しない');
    assert.equal(gate.isBusy(), true);
    assert.equal(gate.finish(next), true);
});

test('再読み込み: 失敗相当 (finally で finish) の後も再要求できる', () => {
    const gate = new reload.PlayerReloadGate();
    for (let i = 0; i < 3; i++) {
        const generation = gate.begin();
        try {
            throw new Error('failed');
        } catch {
            // 失敗しても finally で解除する
        } finally {
            gate.finish(generation);
        }
    }
    assert.notEqual(gate.begin(), null, '永久に無効にならない');
});

const profile = (id, hls, extra = {}) => ({
    id,
    label: id,
    available: true,
    modes: { hls, ...extra },
    videoCodec: 'h264',
    videoBitrate: 1000,
    ...extra,
});

test('ネイティブ画質一覧: modes.hls を持つ利用可能なプロファイルだけ、mode は一意', () => {
    const profiles = [
        profile('auto', 3),
        profile('live-hls-720p', 5),
        { ...profile('unavailable', 7), available: false },
        profile('no-hls', undefined, { mpegts: 9 }),
        profile('dup', 5),
    ];
    const options = quality.buildNativeQualityOptions(profiles);
    assert.deepEqual(options.map(option => option.mode), [3, 5]);
    assert.deepEqual(options.map(option => option.profileId), ['auto', 'live-hls-720p']);
    assert.equal(typeof options[0].label, 'string');
    assert.ok(options[0].label.length > 0, '表示名は PlaybackLabelUtil から作る');
});

test('ネイティブ画質一覧: 不正な mode は捨てる', () => {
    const options = quality.buildNativeQualityOptions([profile('a', 1.5), profile('b', -1), profile('c', 2)]);
    assert.deepEqual(options.map(option => option.mode), [2]);
});

test('ネイティブ画質の対応付け: 提示した一覧の中だけで mode を引く', () => {
    const options = quality.buildNativeQualityOptions([profile('a', 3), profile('b', 5)]);
    assert.equal(quality.findNativeQualityOption(options, 5)?.profileId, 'b');
    assert.equal(quality.findNativeQualityOption(options, 9), null, '一覧に無い mode は対象外');
});

test('ネイティブアダプタ: null は null を返し、正規化された値を返す', () => {
    assert.equal(adapter.createNativePlaybackAdapter(null), null);
    const calls = [];
    const a = adapter.createNativePlaybackAdapter({
        togglePlay: () => calls.push('toggle'),
        seekBy: (d) => calls.push(`by:${d}`),
        seekTo: (p) => calls.push(`to:${p}`),
        getPosition: () => Number.NaN,
        getDuration: () => Infinity,
    });
    a.togglePlay();
    a.seekBy(-10);
    a.setCurrentTime(-5);
    assert.deepEqual(calls, ['toggle', 'by:-10', 'to:0']);
    assert.equal(a.getCurrentTime(), 0);
    assert.equal(a.getDuration(), 0);
});

test('ネイティブアダプタ: メソッドが欠けていても例外を投げない', () => {
    const a = adapter.createNativePlaybackAdapter({});
    a.togglePlay();
    a.seekBy(3);
    a.setCurrentTime(3);
    assert.equal(a.getCurrentTime(), 0);
    assert.equal(a.getDuration(), 0);
    a.seekBy(Number.NaN);
});

test('ネイティブアダプタ: 正常な位置はそのまま返す', () => {
    const a = adapter.createNativePlaybackAdapter({ togglePlay() {}, seekBy() {}, seekTo() {}, getPosition: () => 123.4, getDuration: () => 1800 });
    assert.equal(a.getCurrentTime(), 123.4);
    assert.equal(a.getDuration(), 1800);
});

test('操作バーの監視を外すとき: 監視を持っていた場合だけ表示へ戻す (ネイティブの毎秒 tick で隠れた操作 UI を戻さない)', () => {
    // ネイティブは監視を持たない。毎秒の診断 tick が監視の解除を呼んでも controlsVisible を触らないこと
    assert.equal(controls.shouldRestoreControlsVisibleOnDisconnect(false), false);
    // DPlayer の監視を外すときは、外した後に表示へ戻す (前の隠れた状態を持ち越さない)
    assert.equal(controls.shouldRestoreControlsVisibleOnDisconnect(true), true);
});

test('VideoContainer: ネイティブの毎秒 tick で controlsVisible を無条件に true にしない', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/components/video/VideoContainer.vue'), 'utf8');
    const start = source.indexOf('private disconnectControlsObservation(): void {');
    assert.ok(start >= 0, 'disconnectControlsObservation が見つからない');
    const body = source.slice(start, source.indexOf('\n    }', start));
    assert.match(body, /shouldRestoreControlsVisibleOnDisconnect\(hadObserver\)/);
    assert.doesNotMatch(body, /this\.isWebPlayer\(\) === false\) this\.controlsVisible = true/);
});
