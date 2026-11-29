'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');

// クライアントの util は TypeScript のまま読む。NextEpisodeResolver は src/util の選別器を相対 import するため、
// 相対 require も同じ方法で読み込む (それ以外は client の依存解決に任せる)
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

const { resolveNextEpisode, selectBestEpisodeRecording, sortEpisodeGroups, toSelectorCandidate } = loadModule(
    path.resolve(__dirname, '../../client/src/util/NextEpisodeResolver.ts'),
);

// テスト用の話数・録画を組み立てる
const rec = (recordedId, qualityLevel = 'verified-normal', videoFiles = [{ id: recordedId * 10, type: 'encoded', name: '', size: 1, width: 1920, height: 1080, bitRate: 5000 }]) => ({
    recordedId,
    videoFiles,
    qualityLevel,
    source: 'local',
    reasons: [],
});
const episode = (number, recordings, extra = {}) => ({
    episodeId: number === null ? null : number + 100,
    number,
    title: number === null ? null : `サブタイ${number}`,
    comment: null,
    thumbnail: null,
    watchStatus: null,
    broadcasts: [{ broadcastId: null, channelId: 1, channelName: 'ch', startAt: null, airType: 'first', broadcastComment: null, recordings }],
    ...extra,
});

test('次の話数は現在の話数より大きい最小の話数を選ぶ', () => {
    const episodes = [episode(3, [rec(31)]), episode(1, [rec(11)]), episode(2, [rec(21)])];
    const result = resolveNextEpisode(episodes, 11);
    assert.equal(result.kind, 'found');
    assert.equal(result.target.recordedId, 21);
    assert.equal(result.target.episodeNumber, 2);
    assert.equal(result.target.episodeTitle, 'サブタイ2');
});

test('同じ話数の別録画は次話にしない', () => {
    // 第1話が 2 本ある。現在は 11 (第1話) なので、次は第2話の録画であり 12 (第1話の別録画) ではない
    const episodes = [episode(1, [rec(11), rec(12)]), episode(2, [rec(21)])];
    const result = resolveNextEpisode(episodes, 11);
    assert.equal(result.kind, 'found');
    assert.equal(result.target.recordedId, 21);
});

test('同じ話数に別録画しか無いときは次話が無いとみなす (none)', () => {
    const episodes = [episode(1, [rec(11), rec(12)])];
    assert.deepEqual(resolveNextEpisode(episodes, 11), { kind: 'none' });
});

test('現在の録画の話数が不明なら unknown を返し、従来の判定へ委ねる', () => {
    const episodes = [episode(null, [rec(11)]), episode(2, [rec(21)])];
    assert.deepEqual(resolveNextEpisode(episodes, 11), { kind: 'unknown' });
});

test('一覧に現在の録画が無いときも unknown', () => {
    assert.deepEqual(resolveNextEpisode([episode(1, [rec(11)])], 99), { kind: 'unknown' });
});

test('次の話数の候補が再生できない (videoFiles が空) なら飛ばして、その次の話数を選ぶ', () => {
    const episodes = [episode(1, [rec(11)]), episode(2, [rec(21, 'verified-normal', [])]), episode(3, [rec(31)])];
    const result = resolveNextEpisode(episodes, 11);
    assert.equal(result.kind, 'found');
    assert.equal(result.target.recordedId, 31);
});

test('話数不明の録画は次話の候補にしない', () => {
    const episodes = [episode(1, [rec(11)]), episode(null, [rec(91)])];
    assert.deepEqual(resolveNextEpisode(episodes, 11), { kind: 'none' });
});

test('次の話数の最良候補は選別器の 1 位 (品質が高いものが優先)', () => {
    const episodes = [episode(1, [rec(11)]), episode(2, [rec(21, 'drop-detected'), rec(22, 'verified-normal')])];
    assert.equal(resolveNextEpisode(episodes, 11).target.recordedId, 22);
});

test('同じ話数の複数の放送回を跨いでも 1 位を選ぶ', () => {
    const second = episode(2, [rec(21, 'scramble-detected')]);
    second.broadcasts.push({ broadcastId: 5, channelId: 2, channelName: 'ch2', startAt: 1, airType: 'rerun', broadcastComment: null, recordings: [rec(22, 'verified-normal')] });
    const result = resolveNextEpisode([episode(1, [rec(11)]), second], 11);
    assert.equal(result.target.recordedId, 22);
});

test('selectBestEpisodeRecording は品質の劣る録画より正常な録画を優先する', () => {
    const best = selectBestEpisodeRecording(episode(2, [rec(21, 'drop-detected'), rec(22, 'verified-normal')]));
    assert.equal(best.recordedId, 22);
});

test('selectBestEpisodeRecording は録画が無ければ null', () => {
    assert.equal(selectBestEpisodeRecording(episode(2, [])), null);
});

test('toSelectorCandidate は qualityLevel をそのまま渡す', () => {
    for (const level of ['verified-normal', 'assumed-normal', 'drop-detected', 'scramble-detected', 'incomplete', 'unknown']) {
        const candidate = toSelectorCandidate(rec(1, level));
        assert.equal(candidate.qualityLevel, level);
        assert.equal('dropLog' in candidate, false);
    }
    assert.equal(toSelectorCandidate(rec(1, 'verified-normal', [])).playable, false);
    assert.equal(toSelectorCandidate(rec(1)).source, 'local');
});

test('sortEpisodeGroups は 1 話順・最新話順で並べ、話数不明は末尾に回す (入力は変えない)', () => {
    const input = [episode(2, [rec(21)]), episode(null, [rec(91)]), episode(1, [rec(11)]), episode(3, [rec(31)])];
    const snapshot = input.map(e => e.number);
    assert.deepEqual(sortEpisodeGroups(input, 'episodeAsc').map(e => e.number), [1, 2, 3, null]);
    assert.deepEqual(sortEpisodeGroups(input, 'episodeDesc').map(e => e.number), [3, 2, 1, null]);
    assert.deepEqual(input.map(e => e.number), snapshot);
});

// 話数不明のグループは API の episodeGroupKey が r: / b: になり、number は null のまま。正式な話数として扱わない
const unknownEpisode = (groupKey, recordings) => ({ ...episode(null, recordings), episodeGroupKey: groupKey });
test('話数不明グループ (r: / b: キー) は次話の候補にも正式な話数にもしない', () => {
    const episodes = [
        { ...episode(1, [rec(11)]), episodeGroupKey: 'e:101' },
        unknownEpisode('r:91', [rec(91)]),
        unknownEpisode('b:8', [rec(92), rec(93)]),
    ];
    // 現在は話数 1。話数不明の録画は次話にならず、次の正式な話数も存在しないので none
    assert.deepEqual(resolveNextEpisode(episodes, 11), { kind: 'none' });
});
test('現在の録画が話数不明グループにあれば unknown を返し、従来の判定へ委ねる', () => {
    const episodes = [{ ...episode(2, [rec(21)]), episodeGroupKey: 'e:102' }, unknownEpisode('b:8', [rec(92), rec(93)])];
    assert.deepEqual(resolveNextEpisode(episodes, 92), { kind: 'unknown' });
});
test('話数不明グループは sortEpisodeGroups で末尾に回り、確定話数の次話選択を乱さない', () => {
    const episodes = [unknownEpisode('r:91', [rec(91)]), { ...episode(2, [rec(21)]), episodeGroupKey: 'e:102' }, { ...episode(1, [rec(11)]), episodeGroupKey: 'e:101' }];
    assert.deepEqual(sortEpisodeGroups(episodes, 'episodeAsc').map(e => e.episodeGroupKey), ['e:101', 'e:102', 'r:91']);
    const result = resolveNextEpisode(episodes, 11);
    assert.equal(result.kind, 'found');
    assert.equal(result.target.recordedId, 21);
});
