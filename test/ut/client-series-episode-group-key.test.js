'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');

// クライアントの util は TypeScript のまま読む (client-series-collection-view.test.js と同じ方法)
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
    const requireFrom = id => (id.startsWith('.') ? loadModule(resolveTsPath(path.resolve(dir, id))) : clientRequire(id));
    new Function('require', 'module', 'exports', outputText)(requireFrom, loaded, loaded.exports);
    return loaded.exports;
}

const keyUtil = loadModule(path.resolve(__dirname, '../../client/src/util/SeriesEpisodeGroupKey.ts'));
const nextEpisode = loadModule(path.resolve(__dirname, '../../client/src/util/NextEpisodeResolver.ts'));
const { seriesEpisodeGroupKey, toggleEpisodeGroupKey, expandAllEpisodeGroupKeys, sanitizeExpandedEpisodeKeys } = keyUtil;

const recording = (recordedId) => ({
    recordedId,
    videoFiles: [{ id: recordedId, type: 'ts', name: `r${recordedId}.ts`, size: 1000, width: 1920, height: 1080, bitRate: null }],
    qualityLevel: 'normal',
    source: 'local',
    reasons: [],
});

const broadcast = (overrides = {}) => ({
    broadcastId: null,
    broadcastGroupKey: 'r:1',
    metadataStatus: 'recording-only',
    channelId: 1,
    channelName: 'テスト局',
    startAt: 1000,
    airType: 'unknown',
    subTitle: null,
    broadcastComment: null,
    recordings: [recording(1)],
    ...overrides,
});

// 話数確定のグループ (サーバは episodeGroupKey = e:<episodeId>)
const confirmed = (episodeId, number) => ({
    episodeId,
    episodeGroupKey: `e:${episodeId}`,
    number,
    title: null,
    comment: null,
    thumbnail: null,
    watchStatus: null,
    broadcasts: [broadcast({ broadcastId: episodeId * 10, broadcastGroupKey: `b:${episodeId * 10}`, metadataStatus: 'confirmed', recordings: [recording(episodeId)] })],
});

// 話数不明のグループ。同じ放送回の録画を束ねた b: と、放送回の無い録画ごとの r:
const unknownByBroadcast = (broadcastId, recordedId) => ({
    episodeId: null,
    episodeGroupKey: `b:${broadcastId}`,
    number: null,
    title: null,
    comment: null,
    thumbnail: null,
    watchStatus: null,
    broadcasts: [broadcast({ broadcastId, broadcastGroupKey: `b:${broadcastId}`, metadataStatus: 'confirmed', recordings: [recording(recordedId)] })],
});
const unknownByRecording = (recordedId) => ({
    episodeId: null,
    episodeGroupKey: `r:${recordedId}`,
    number: null,
    title: null,
    comment: null,
    thumbnail: null,
    watchStatus: null,
    broadcasts: [broadcast({ broadcastId: null, broadcastGroupKey: `r:${recordedId}`, recordings: [recording(recordedId)] })],
});

/** 表示中の一覧で、ある話数グループが展開されているか (SeriesEpisodeList の expanded.includes と同じ判定) */
const isExpanded = (expanded, episode) => expanded.includes(seriesEpisodeGroupKey(episode));

test('展開キーは API の episodeGroupKey をそのまま使う', () => {
    assert.equal(seriesEpisodeGroupKey(confirmed(5, 3)), 'e:5');
    assert.equal(seriesEpisodeGroupKey(unknownByBroadcast(77, 9)), 'b:77');
    assert.equal(seriesEpisodeGroupKey(unknownByRecording(9)), 'r:9');
    // API のキーが優先される (枠や放送回の値から組み立て直さない)
    assert.equal(seriesEpisodeGroupKey({ ...confirmed(5, 3), episodeGroupKey: 'e:5-server' }), 'e:5-server');
});

test('話数不明の A と B は別のキーになり、片方を開いても他方は開かない', () => {
    const unknownA = unknownByBroadcast(100, 1);
    const unknownB = unknownByRecording(2);
    assert.notEqual(seriesEpisodeGroupKey(unknownA), seriesEpisodeGroupKey(unknownB));
    assert.notEqual(seriesEpisodeGroupKey(unknownA), 'unknown');
    assert.notEqual(seriesEpisodeGroupKey(unknownB), 'unknown');

    let expanded = [];
    expanded = toggleEpisodeGroupKey(expanded, seriesEpisodeGroupKey(unknownA));
    assert.equal(isExpanded(expanded, unknownA), true);
    assert.equal(isExpanded(expanded, unknownB), false, 'A を開いても B は開かない');

    expanded = toggleEpisodeGroupKey(expanded, seriesEpisodeGroupKey(unknownB));
    assert.equal(isExpanded(expanded, unknownA), true, 'B を開いても A は開いたまま');
    assert.equal(isExpanded(expanded, unknownB), true);

    expanded = toggleEpisodeGroupKey(expanded, seriesEpisodeGroupKey(unknownA));
    assert.equal(isExpanded(expanded, unknownA), false, 'A を閉じても B は開いたまま');
    assert.equal(isExpanded(expanded, unknownB), true);
});

test('話数不明同士でも確定した話数とは独立に開閉する', () => {
    const episodes = [confirmed(1, 1), unknownByBroadcast(100, 1), unknownByRecording(2)];
    let expanded = toggleEpisodeGroupKey([], seriesEpisodeGroupKey(episodes[0]));
    assert.deepEqual(expanded, ['e:1']);
    expanded = toggleEpisodeGroupKey(expanded, seriesEpisodeGroupKey(episodes[2]));
    assert.deepEqual(expanded, ['e:1', 'r:2']);
    assert.equal(isExpanded(expanded, episodes[1]), false);
});

test('全て展開は話数不明のグループも含めて全グループを開く (重複なし)', () => {
    const episodes = [confirmed(1, 1), unknownByBroadcast(100, 1), unknownByRecording(2), unknownByRecording(3)];
    const keys = expandAllEpisodeGroupKeys(episodes);
    assert.deepEqual(keys, ['e:1', 'b:100', 'r:2', 'r:3']);
    assert.equal(new Set(keys).size, episodes.length);
    for (const episode of episodes) assert.equal(isExpanded(keys, episode), true);
    assert.ok(!keys.includes('unknown'));
});

test('キーは一覧内の位置や再取得に依存しない (同じ録画なら同じキー)', () => {
    const episodes = [confirmed(1, 1), unknownByBroadcast(100, 1), unknownByRecording(2), confirmed(2, 2)];
    const before = episodes.map(episode => seriesEpisodeGroupKey(episode));
    // 並べ替え (最新話順など) をしても、同じグループは同じキー
    const reversed = [...episodes].reverse().map(episode => seriesEpisodeGroupKey(episode));
    assert.deepEqual(reversed.reverse(), before);
    // ページ分割 (offset 0 と offset 2) で取り直したあとも、同じグループは同じキー
    const pageA = episodes.slice(0, 2).map(episode => seriesEpisodeGroupKey(episode));
    const pageB = episodes.slice(2).map(episode => seriesEpisodeGroupKey(episode));
    assert.deepEqual([...pageA, ...pageB], before);
    // 再取得 (オブジェクトが作り直される) でも同じ
    const refetched = JSON.parse(JSON.stringify(episodes)).map(episode => seriesEpisodeGroupKey(episode));
    assert.deepEqual(refetched, before);
});

test('episodeGroupKey が無い旧応答は同じ規則で作り直し、話数不明同士を区別する', () => {
    const legacy = episode => {
        const copy = { ...episode };
        delete copy.episodeGroupKey;
        return copy;
    };
    assert.equal(seriesEpisodeGroupKey(legacy(confirmed(5, 3))), 'e:5');
    assert.equal(seriesEpisodeGroupKey(legacy(unknownByBroadcast(77, 9))), 'b:77');
    assert.equal(seriesEpisodeGroupKey(legacy(unknownByRecording(9))), 'r:9');
    assert.notEqual(
        seriesEpisodeGroupKey(legacy(unknownByBroadcast(77, 9))),
        seriesEpisodeGroupKey(legacy(unknownByRecording(9))),
    );
    // 空の文字列も「無い」と同じ扱い
    assert.equal(seriesEpisodeGroupKey({ ...confirmed(5, 3), episodeGroupKey: '' }), 'e:5');
});

test('保存された展開状態は旧形式 (\'unknown\'・数値) を捨て、例外を出さない', () => {
    assert.deepEqual(sanitizeExpandedEpisodeKeys(['unknown', '103', 'e:103', 'b:7', 'r:9']), ['e:103', 'b:7', 'r:9']);
    assert.deepEqual(sanitizeExpandedEpisodeKeys(null), []);
    assert.deepEqual(sanitizeExpandedEpisodeKeys(undefined), []);
    assert.deepEqual(sanitizeExpandedEpisodeKeys(103), []);
    assert.deepEqual(sanitizeExpandedEpisodeKeys('e:1'), []);
    assert.deepEqual(sanitizeExpandedEpisodeKeys({ 0: 'e:1' }), []);
    assert.deepEqual(sanitizeExpandedEpisodeKeys([1, null, {}, ['e:1'], 'e:1 ', 'e:', 'x:1']), []);
    assert.deepEqual(sanitizeExpandedEpisodeKeys(['e:1', 'e:1', 'b:2']), ['e:1', 'b:2'], '重複は除く');
});

test('sessionStorage の壊れた JSON 由来の値でも、旧形式を読んだあとに全て展開できる', () => {
    const saved = JSON.parse('{"expanded":["unknown","103"],"scrollY":12}');
    const expanded = sanitizeExpandedEpisodeKeys(saved.expanded);
    assert.deepEqual(expanded, []);
    const episodes = [confirmed(1, 1), unknownByBroadcast(100, 1)];
    assert.deepEqual(expandAllEpisodeGroupKeys(episodes), ['e:1', 'b:100']);
});

test('NextUpPanel は話数不明・未確定のグループを正式な話数として扱わない (キーと次話の判定)', () => {
    const unknownA = unknownByBroadcast(100, 1);
    const unknownB = unknownByRecording(2);
    const key = seriesEpisodeGroupKey(unknownA);
    // 話数不明は e: (話数確定) のキーにならず、話数 ID の文字列にもならない
    assert.ok(!key.startsWith('e:'));
    assert.notEqual(key, '100');
    assert.notEqual(seriesEpisodeGroupKey(unknownB), seriesEpisodeGroupKey(unknownA));

    // 話数不明のグループは次話の候補にならない (number が無いので比較対象外)
    const current = confirmed(1, 1);
    const episodes = [current, unknownA, unknownB];
    const resolution = nextEpisode.resolveNextEpisode(episodes, current.broadcasts[0].recordings[0].recordedId);
    assert.equal(resolution.kind, 'none', '話数不明しか後に無ければ次話は無い');

    // 並び替えでは話数不明を末尾へ回す
    const sorted = nextEpisode.sortEpisodeGroups([unknownA, confirmed(3, 3), unknownB, confirmed(2, 2)], 'episodeAsc');
    assert.deepEqual(sorted.map(episode => seriesEpisodeGroupKey(episode)), ['e:2', 'e:3', 'b:100', 'r:2']);
});

test('展開状態を読み書きする画面は話数不明を \'unknown\' の文字列で代用しない', () => {
    const files = [
        'client/src/components/recorded/watch/NextUpPanel.vue',
        'client/src/components/series/SeriesEpisodeList.vue',
        'client/src/views/SeriesDetail.vue',
    ];
    for (const file of files) {
        const source = fs.readFileSync(path.resolve(__dirname, '../..', file), 'utf8');
        assert.ok(!/episodeId === null \? 'unknown'/.test(source), `${file} に episodeId 由来の 'unknown' キーが残っている`);
        assert.ok(/SeriesEpisodeGroupKey'/.test(source), `${file} は SeriesEpisodeGroupKey の関数を使う`);
    }
});
