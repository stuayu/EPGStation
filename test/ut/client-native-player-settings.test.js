'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');

const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/platform/nativePlayerSettingsUtils.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
const {
    normalizeNativePlayerSettings,
    readNativePlayerSettings,
    saveNativePlayerSettings,
    resolveDirectPlaybackRoute,
    shouldUseNativePlayer,
    resolveRecordedPlayButtonLayout,
    pickPrimaryVideoFile,
    DEFAULT_NATIVE_PLAYER_SETTINGS,
    NATIVE_PLAYER_SETTINGS_KEY,
} = loaded.exports;

/** localStorage を差し替えて読み書きを検証する。終わったら元へ戻す */
function withLocalStorage(impl, fn) {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { value: impl, configurable: true, writable: true });
    try {
        return fn();
    } finally {
        if (original === undefined) delete globalThis.localStorage;
        else Object.defineProperty(globalThis, 'localStorage', original);
    }
}

function memoryStorage(initial = {}) {
    const store = new Map(Object.entries(initial));
    return {
        getItem: key => (store.has(key) ? store.get(key) : null),
        setItem: (key, value) => store.set(key, String(value)),
        dump: () => Object.fromEntries(store),
    };
}

test('既定値は無効で、録画の再生先はアプリ内 (実験的機能は利用者が明示的に有効にする)', () => {
    assert.deepEqual(DEFAULT_NATIVE_PLAYER_SETTINGS, { enabled: false, directPlaybackTarget: 'internal' });
    assert.equal(NATIVE_PLAYER_SETTINGS_KEY, 'epgstation.platform.nativePlayer');
});

test('保存値が不正・欠落のときは既定値 (無効・アプリ内) に戻す', () => {
    for (const value of [null, undefined, 'x', 1, true, [], {}, { enabled: 'yes' }]) {
        assert.deepEqual(normalizeNativePlayerSettings(value), { enabled: false, directPlaybackTarget: 'internal' });
    }
});

test('旧設定 (directPlaybackTarget キー無し) は enabled を保ったまま internal に補正する', () => {
    assert.deepEqual(normalizeNativePlayerSettings({ enabled: true }), { enabled: true, directPlaybackTarget: 'internal' });
    // 保存済みの enabled:false を true に変えない (補正で有効化しない)
    assert.deepEqual(normalizeNativePlayerSettings({ enabled: false }), { enabled: false, directPlaybackTarget: 'internal' });
});

test('directPlaybackTarget は external だけを外部として採用し、不正値は internal に補正する', () => {
    assert.equal(normalizeNativePlayerSettings({ enabled: true, directPlaybackTarget: 'external' }).directPlaybackTarget, 'external');
    for (const target of ['internal', 'bogus', '', null, 1, 'EXTERNAL']) {
        assert.equal(normalizeNativePlayerSettings({ enabled: true, directPlaybackTarget: target }).directPlaybackTarget, 'internal');
    }
});

test('読み込み: 旧形式の保存値も enabled を変えずに読める (localStorage)', () => {
    withLocalStorage(memoryStorage({ [NATIVE_PLAYER_SETTINGS_KEY]: '{"enabled":true}' }), () => {
        assert.deepEqual(readNativePlayerSettings(), { enabled: true, directPlaybackTarget: 'internal' });
    });
    withLocalStorage(memoryStorage({ [NATIVE_PLAYER_SETTINGS_KEY]: '{"enabled":false}' }), () => {
        assert.deepEqual(readNativePlayerSettings(), { enabled: false, directPlaybackTarget: 'internal' });
    });
    withLocalStorage(memoryStorage({ [NATIVE_PLAYER_SETTINGS_KEY]: '{"enabled":false,"directPlaybackTarget":"external"}' }), () => {
        assert.deepEqual(readNativePlayerSettings(), { enabled: false, directPlaybackTarget: 'external' });
    });
});

test('読み込み: 壊れた JSON・localStorage の例外は既定値 (無効) へ戻す', () => {
    withLocalStorage(memoryStorage({ [NATIVE_PLAYER_SETTINGS_KEY]: '{broken' }), () => {
        assert.deepEqual(readNativePlayerSettings(), { enabled: false, directPlaybackTarget: 'internal' });
    });
    withLocalStorage(
        {
            getItem: () => {
                throw new Error('blocked');
            },
        },
        () => {
            assert.deepEqual(readNativePlayerSettings(), { enabled: false, directPlaybackTarget: 'internal' });
        },
    );
});

test('保存: 正規化した値を端末の localStorage へ書く。書けない環境でも例外にしない', () => {
    const storage = memoryStorage();
    withLocalStorage(storage, () => {
        saveNativePlayerSettings({ enabled: true, directPlaybackTarget: 'external' });
    });
    assert.deepEqual(JSON.parse(storage.dump()[NATIVE_PLAYER_SETTINGS_KEY]), { enabled: true, directPlaybackTarget: 'external' });

    withLocalStorage(
        {
            setItem: () => {
                throw new Error('quota');
            },
        },
        () => {
            assert.doesNotThrow(() => saveNativePlayerSettings({ enabled: true, directPlaybackTarget: 'internal' }));
        },
    );
});

test('ネイティブアプリで設定が有効ならライブ・録画のネイティブ再生を試みる', () => {
    const on = { isNativeApp: true, enabled: true, isLive: true };
    assert.equal(shouldUseNativePlayer(on), true);
    assert.equal(shouldUseNativePlayer({ ...on, isNativeApp: false }), false);
    assert.equal(shouldUseNativePlayer({ ...on, enabled: false }), false);
    assert.equal(shouldUseNativePlayer({ ...on, isLive: false }), true);
});

test('録画を開く行き先: (1) ネイティブ+internal+有効 は native', () => {
    const settings = { enabled: true, directPlaybackTarget: 'internal' };
    assert.equal(resolveDirectPlaybackRoute({ isNativeApp: true, settings, externalUrl: 'vlc://x' }), 'native');
});

test('録画を開く行き先: (2) ネイティブ+internal+無効 は dplayer-internal (外部へ渡さない)', () => {
    const settings = { enabled: false, directPlaybackTarget: 'internal' };
    assert.equal(resolveDirectPlaybackRoute({ isNativeApp: true, settings, externalUrl: 'vlc://x' }), 'dplayer-internal');
});

test('録画を開く行き先: (3) ネイティブ+明示 external は external (有効・無効どちらでも)', () => {
    for (const enabled of [true, false]) {
        const settings = { enabled, directPlaybackTarget: 'external' };
        assert.equal(resolveDirectPlaybackRoute({ isNativeApp: true, settings, externalUrl: 'vlc://x' }), 'external');
    }
});

test('録画を開く行き先: (3b) external でも外部 URL が空・未定義なら内部へ戻す (未定義 URL を開かない)', () => {
    for (const enabled of [true, false]) {
        const settings = { enabled, directPlaybackTarget: 'external' };
        for (const externalUrl of ['', null, undefined]) {
            const route = resolveDirectPlaybackRoute({ isNativeApp: true, settings, externalUrl });
            assert.equal(route, enabled ? 'native' : 'dplayer-internal');
            assert.notEqual(route, 'external');
        }
    }
});

test('録画を開く行き先: (4) 通常の Web ブラウザは設定に関係なく web-legacy (従来挙動)', () => {
    for (const settings of [
        { enabled: false, directPlaybackTarget: 'internal' },
        { enabled: true, directPlaybackTarget: 'internal' },
        { enabled: true, directPlaybackTarget: 'external' },
    ]) {
        assert.equal(resolveDirectPlaybackRoute({ isNativeApp: false, settings, externalUrl: 'vlc://x' }), 'web-legacy');
    }
});

test('録画詳細の再生ボタンは、iOS のネイティブプレイヤー有効のときだけ 1 つにまとめる', () => {
    const on = { enabled: true, directPlaybackTarget: 'internal' };
    const off = { enabled: false, directPlaybackTarget: 'internal' };
    assert.equal(resolveRecordedPlayButtonLayout({ isNativeApp: true, settings: on, os: 'ios' }), 'single');
    assert.equal(resolveRecordedPlayButtonLayout({ isNativeApp: true, settings: off, os: 'ios' }), 'multiple');
    assert.equal(resolveRecordedPlayButtonLayout({ isNativeApp: true, settings: on, os: 'android' }), 'multiple');
    assert.equal(resolveRecordedPlayButtonLayout({ isNativeApp: false, settings: on, os: 'ios' }), 'multiple');
    assert.equal(resolveRecordedPlayButtonLayout({ isNativeApp: true, settings: on, os: 'web' }), 'multiple');
});

test('「再生」1 つのときの録画ファイルは、エンコード済みを優先し、無ければ先頭、空なら null', () => {
    const ts1 = { id: 1, type: 'ts' };
    const enc = { id: 2, type: 'encoded' };
    assert.equal(pickPrimaryVideoFile([ts1, enc]), enc);
    assert.equal(pickPrimaryVideoFile([ts1]), ts1);
    assert.equal(pickPrimaryVideoFile([]), null);
    assert.equal(pickPrimaryVideoFile(undefined), null);
    assert.equal(pickPrimaryVideoFile(null), null);
});
