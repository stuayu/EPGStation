'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');

// client の TS を transpile して読む。EpisodePlaybackCarry は src/util の判定関数を相対 import するため、相対 require も同じ方法で解決する
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const moduleCache = new Map();

function resolveTsPath(base) {
    for (const candidate of [base, `${base}.ts`, path.join(base, 'index.ts')]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
    throw new Error(`module not found: ${base}`);
}

function loadModule(absolutePath) {
    if (moduleCache.has(absolutePath)) return moduleCache.get(absolutePath).exports;
    const source = fs.readFileSync(absolutePath, 'utf8');
    const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
    const loaded = { exports: {} };
    moduleCache.set(absolutePath, loaded);
    const dir = path.dirname(absolutePath);
    const requireFrom = (id) => (id.startsWith('.') ? loadModule(resolveTsPath(path.resolve(dir, id))) : clientRequire(id));
    new Function('require', 'module', 'exports', outputText)(requireFrom, loaded, loaded.exports);
    return loaded.exports;
}

const carry = loadModule(path.resolve(__dirname, '../../client/src/util/media/EpisodePlaybackCarry.ts'));

test('findBroadcastIdOfRecording finds the broadcast that holds the recording, or null', () => {
    const episodes = [
        { broadcasts: [{ broadcastId: 11, recordings: [{ recordedId: 1 }, { recordedId: 2 }] }] },
        { broadcasts: [{ broadcastId: null, recordings: [{ recordedId: 3 }] }, { broadcastId: 22, recordings: [{ recordedId: 4 }] }] },
    ];
    assert.equal(carry.findBroadcastIdOfRecording(episodes, 2), 11);
    assert.equal(carry.findBroadcastIdOfRecording(episodes, 4), 22);
    // 放送回が不明な録画は null (引き継ぎ判定で broadcast-unknown になる)
    assert.equal(carry.findBroadcastIdOfRecording(episodes, 3), null);
    assert.equal(carry.findBroadcastIdOfRecording(episodes, 99), null);
});

test('findVideoFileTiming returns startAt (ms) and duration (s), with null / 0 for missing values', () => {
    const files = [
        { id: 5, startAt: 1_700_000_000_000, duration: 1440.5 },
        { id: 6 },
    ];
    assert.deepEqual(carry.findVideoFileTiming(files, 5), { startAt: 1_700_000_000_000, duration: 1440.5 });
    assert.deepEqual(carry.findVideoFileTiming(files, 6), { startAt: null, duration: 0 });
    assert.equal(carry.findVideoFileTiming(files, 7), null);
});

test('readCurrentPlayback returns null without a provider and rejects non-finite values', () => {
    carry.setCurrentPlaybackProvider(null);
    assert.equal(carry.readCurrentPlayback(), null);

    carry.setCurrentPlaybackProvider(() => ({ videoFileId: 5, position: Number.NaN, duration: 100 }));
    assert.equal(carry.readCurrentPlayback(), null);

    carry.setCurrentPlaybackProvider(() => ({ videoFileId: 5, position: 10, duration: 0 }));
    assert.equal(carry.readCurrentPlayback(), null);

    carry.setCurrentPlaybackProvider(() => ({ videoFileId: 5, position: 42, duration: 1440 }));
    assert.deepEqual(carry.readCurrentPlayback(), { videoFileId: 5, position: 42, duration: 1440 });

    carry.setCurrentPlaybackProvider(null);
    assert.equal(carry.readCurrentPlayback(), null);
});

test('describeEpisodeCarryFailure uses the spec message for another broadcast', () => {
    assert.equal(carry.describeEpisodeCarryFailure('different-broadcast'), 'この録画には再生位置を引き継げません (別の放送回)');
    assert.match(carry.describeEpisodeCarryFailure('broadcast-unknown'), /放送回を特定できません/);
    assert.match(carry.describeEpisodeCarryFailure('after-end'), /同じ場面がありません/);
    assert.match(carry.describeEpisodeCarryFailure('before-start'), /同じ場面がありません/);
});

test('buildEpisodeCarryRoute adds position to the watch route only and keeps its query', () => {
    const watch = { path: '/recorded/watch', query: { videoId: '9', recordedId: '4' } };
    assert.deepEqual(carry.buildEpisodeCarryRoute(watch, 12.7), { path: '/recorded/watch', query: { videoId: '9', recordedId: '4', position: '12' } });
    // 0 秒は position=0 として付く (先頭からの明示)
    assert.deepEqual(carry.buildEpisodeCarryRoute(watch, 0).query.position, '0');
    // 配信方式の経路 (WatchRecordedStreaming も position を読む) にも付く。詳細ページは対象外
    const streaming = carry.buildEpisodeCarryRoute({ path: '/recorded/streaming/9', query: { recordedId: '4', streamingType: 'hls', mode: '0' } }, 12);
    assert.deepEqual(streaming, { path: '/recorded/streaming/9', query: { recordedId: '4', streamingType: 'hls', mode: '0', position: '12' } });
    assert.equal(carry.buildEpisodeCarryRoute({ path: '/recorded/detail/4', query: {} }, 12), null);
    assert.equal(carry.buildEpisodeCarryRoute('/recorded/detail/4', 12), null);
    assert.equal(carry.buildEpisodeCarryRoute(watch, -1), null);
    assert.equal(carry.buildEpisodeCarryRoute(watch, Number.NaN), null);
});

test('resolveEpisodeCarryVideoId reads the id from the query (watch) or the path (streaming)', () => {
    assert.equal(carry.resolveEpisodeCarryVideoId({ path: '/recorded/watch', query: { videoId: '20', recordedId: '2' } }), 20);
    assert.equal(carry.resolveEpisodeCarryVideoId({ path: '/recorded/streaming/31', query: { recordedId: '2' } }), 31);
    assert.equal(carry.resolveEpisodeCarryVideoId({ path: '/recorded/detail/2', query: {} }), null);
    assert.equal(carry.resolveEpisodeCarryVideoId('/recorded/detail/2'), null);
});

test('resolveEpisodeCarry: same broadcast with different file start times shifts the position', () => {
    // 移動元は録画開始 1000 秒後 (番組時刻 = 開始 + 300s)。移動先の録画は 60 秒遅く始まっている → 240 秒の位置
    const from = 1_700_000_000_000;
    const result = carry.resolveEpisodeCarry({
        from: { broadcastId: 7, startAt: from, position: 300 },
        to: { broadcastId: 7, startAt: from + 60_000, duration: 1440 },
    });
    assert.deepEqual(result, { carried: true, position: 240, corrected: true });

    const noStart = carry.resolveEpisodeCarry({
        from: { broadcastId: 7, startAt: null, position: 300 },
        to: { broadcastId: 7, startAt: from, duration: 1440 },
    });
    assert.deepEqual(noStart, { carried: true, position: 300, corrected: false });
});

test('resolveEpisodeCarry: different broadcast and unknown broadcast are not carried', () => {
    const other = carry.resolveEpisodeCarry({
        from: { broadcastId: 7, startAt: null, position: 300 },
        to: { broadcastId: 8, startAt: null, duration: 1440 },
    });
    assert.equal(other.carried, false);
    assert.equal(other.reason, 'different-broadcast');

    const unknown = carry.resolveEpisodeCarry({
        from: { broadcastId: null, startAt: null, position: 300 },
        to: { broadcastId: null, startAt: null, duration: 1440 },
    });
    assert.equal(unknown.reason, 'broadcast-unknown');
});

test('resolveEpisodeCarry: position outside the destination is refused', () => {
    const start = 1_700_000_000_000;
    // 移動先は移動元より 600 秒後に始まる → 補正後は負 (移動先に映っていない)
    const before = carry.resolveEpisodeCarry({
        from: { broadcastId: 7, startAt: start, position: 100 },
        to: { broadcastId: 7, startAt: start + 600_000, duration: 1440 },
    });
    assert.equal(before.reason, 'before-start');
    // 移動先の長さを超える
    const after = carry.resolveEpisodeCarry({
        from: { broadcastId: 7, startAt: start, position: 1000 },
        to: { broadcastId: 7, startAt: start, duration: 600 },
    });
    assert.equal(after.reason, 'after-end');
});

test('end to end: a carried position becomes the ?position= of the watch route, a refused one leaves the route alone', () => {
    const episodes = [{ broadcasts: [{ broadcastId: 7, recordings: [{ recordedId: 1 }, { recordedId: 2 }] }] }];
    const fromBroadcast = carry.findBroadcastIdOfRecording(episodes, 1);
    const toBroadcast = carry.findBroadcastIdOfRecording(episodes, 2);
    const result = carry.resolveEpisodeCarry({
        from: { broadcastId: fromBroadcast, startAt: null, position: 615.9 },
        to: { broadcastId: toBroadcast, startAt: null, duration: 1440 },
    });
    assert.equal(result.carried, true);
    const route = carry.buildEpisodeCarryRoute({ path: '/recorded/watch', query: { videoId: '20', recordedId: '2' } }, result.position);
    assert.equal(route.query.position, '616');
    assert.equal(route.query.videoId, '20');

    const refused = carry.resolveEpisodeCarry({
        from: { broadcastId: fromBroadcast, startAt: null, position: 615 },
        to: { broadcastId: null, startAt: null, duration: 1440 },
    });
    assert.equal(refused.carried, false);
    assert.match(carry.describeEpisodeCarryFailure(refused.reason), /放送回を特定できません/);
});

test('同じ放送回の別録画は streaming 経路に位置を付け、別放送回は引き継がず通知理由を返す', () => {
    const episodes = [{ broadcasts: [
        { broadcastId: 7, recordings: [{ recordedId: 1 }, { recordedId: 2 }] },
        { broadcastId: 8, recordings: [{ recordedId: 3 }] },
    ] }];
    const location = { path: '/recorded/streaming/31', query: { recordedId: '2', mode: '0' } };
    const from = { broadcastId: carry.findBroadcastIdOfRecording(episodes, 1), startAt: null, position: 120 };
    const same = carry.resolveEpisodeCarry({ from, to: { broadcastId: carry.findBroadcastIdOfRecording(episodes, 2), startAt: null, duration: 600 } });
    assert.equal(carry.resolveEpisodeCarryVideoId(location), 31);
    assert.equal(same.carried, true);
    assert.deepEqual(carry.buildEpisodeCarryRoute(location, same.position), {
        path: '/recorded/streaming/31', query: { recordedId: '2', mode: '0', position: '120' },
    });

    const other = carry.resolveEpisodeCarry({ from, to: { broadcastId: carry.findBroadcastIdOfRecording(episodes, 3), startAt: null, duration: 600 } });
    assert.equal(other.carried, false);
    assert.equal(other.reason, 'different-broadcast');
    assert.match(carry.describeEpisodeCarryFailure(other.reason), /別の放送回/);
});
