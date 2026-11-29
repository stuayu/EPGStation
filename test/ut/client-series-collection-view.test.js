'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');

// クライアントの util は TypeScript のまま読む (client-next-episode-resolver.test.js と同じ方法)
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

const view = loadModule(path.resolve(__dirname, '../../client/src/util/SeriesCollectionView.ts'));

const slot = (overrides = {}) => ({
    seasonNumber: 1,
    episodeNumber: 3,
    episodeId: 103,
    state: 'saved',
    recordedCount: 1,
    playableCount: 1,
    bestRecordedId: 1,
    listIndex: 0,
    reasons: [],
    replacements: [],
    ...overrides,
});
const summary = (counts = {}) => {
    const full = { saved: 0, alternative: 0, 'quality-issue': 0, missing: 0, 'not-aired': 0, unknown: 0, ...counts };
    return {
        normalEpisodes: full.saved + full.alternative,
        missingEpisodes: full.missing,
        qualityIssueEpisodes: full['quality-issue'],
        notAiredEpisodes: full['not-aired'],
        unknownEpisodes: full.unknown,
        episodeCount: 0,
        recordedCount: 0,
        duplicateEpisodeCount: 0,
        counts: full,
    };
};

test('状態ごとに文言とアイコンを持ち、色以外でも区別できる', () => {
    const states = ['saved', 'alternative', 'quality-issue', 'missing', 'not-aired', 'unknown'];
    const labels = states.map(view.seriesCollectionStateLabel);
    assert.equal(new Set(labels).size, states.length, 'ラベルは重複しない');
    const icons = states.map(view.seriesCollectionStateIcon);
    assert.equal(new Set(icons).size, states.length, 'アイコンは重複しない');
    assert.ok(icons.every(icon => icon.startsWith('mdi-')));
    assert.equal(view.seriesCollectionStateLabel('missing'), '欠番');
    assert.equal(view.seriesCollectionStateLabel('not-aired'), '未放送');
});

test('話数の表示名: 話数が不明なら「話数不明」、複数シーズンではシーズンを付ける', () => {
    assert.equal(view.seriesCollectionEpisodeLabel(slot(), false), '第3話');
    assert.equal(view.seriesCollectionEpisodeLabel(slot(), true), 'S1 第3話');
    assert.equal(view.seriesCollectionEpisodeLabel(slot({ seasonNumber: null, episodeNumber: null, episodeId: null }), true), '話数不明');
});

test('録画の件数は録画ファイル数ではなく録画の件数として書く', () => {
    assert.equal(view.seriesCollectionRecordingText(slot({ recordedCount: 0, playableCount: 0 })), '録画なし');
    assert.equal(view.seriesCollectionRecordingText(slot({ recordedCount: 2, playableCount: 1 })), '録画 2 件 (再生可能 1 件)');
});

test('スクリーンリーダー向けの説明は状態・録画・理由を文字で持つ', () => {
    const text = view.seriesCollectionAriaLabel(slot({ state: 'missing', recordedCount: 0, playableCount: 0, reasons: ['放送済みと判定できますが、録画がありません'] }), false);
    assert.equal(text, '第3話: 欠番、録画なし、放送済みと判定できますが、録画がありません');
});

const group = (overrides = {}) => ({
    episodeId: 103,
    episodeGroupKey: 'e:103',
    number: 3,
    title: null,
    comment: null,
    thumbnail: null,
    watchStatus: null,
    broadcasts: [],
    ...overrides,
});

test('話数一覧の展開キーは枠の話数 ID で一覧を引き、そのグループの episodeGroupKey を返す', () => {
    const episodes = [group({ episodeId: 102, episodeGroupKey: 'e:102' }), group({ episodeId: 103, episodeGroupKey: 'e:103' })];
    assert.equal(view.seriesCollectionEpisodeKey(slot({ episodeId: 103 }), episodes), 'e:103');
    // API のキーをそのまま使う (枠側から組み立て直さない)
    const renamed = [group({ episodeId: 103, episodeGroupKey: 'e:103-api' })];
    assert.equal(view.seriesCollectionEpisodeKey(slot({ episodeId: 103 }), renamed), 'e:103-api');
});

test('録画の無い話数 (話数 ID なし) と、絞り込みで一覧に無い話数は null', () => {
    const episodes = [group({ episodeId: 103, episodeGroupKey: 'e:103' })];
    assert.equal(view.seriesCollectionEpisodeKey(slot({ episodeId: null }), episodes), null);
    assert.equal(view.seriesCollectionEpisodeKey(slot({ episodeId: 999 }), episodes), null);
    assert.equal(view.seriesCollectionEpisodeKey(slot({ episodeId: 103 }), []), null);
});

test('枠の安定キーは話数番号とシーズンで決まり、話数不明は unknown と読む', () => {
    assert.equal(view.seriesCollectionSlotKey(slot()), '1:3');
    assert.equal(view.seriesCollectionSlotKey(slot({ seasonNumber: null, episodeNumber: null, episodeId: null })), 'x:unknown');
});

test('複数シーズンの判定と、シーズンごとの行 (元の位置 index を保つ)', () => {
    const episodes = [
        slot({ seasonNumber: 1, episodeNumber: 1 }),
        slot({ seasonNumber: 1, episodeNumber: 2 }),
        slot({ seasonNumber: 2, episodeNumber: 1 }),
        slot({ seasonNumber: null, episodeNumber: null, episodeId: null }),
    ];
    assert.equal(view.hasMultipleSeasons(episodes), true);
    assert.equal(view.hasMultipleSeasons(episodes.slice(0, 2)), false);
    const groups = view.seriesCollectionSeasonGroups(episodes);
    assert.deepEqual(groups.map(group => group.label), ['S1', 'S2', '話数不明']);
    assert.deepEqual(groups[0].items.map(item => item.index), [0, 1]);
    assert.deepEqual(groups[1].items.map(item => item.index), [2]);
    assert.deepEqual(groups[2].items.map(item => item.index), [3]);
});

test('集計の表示行は状態の順で、件数が無い状態は 0 になる', () => {
    const items = view.seriesCollectionSummaryItems(summary({ saved: 4, missing: 2 }));
    assert.deepEqual(items.map(item => item.state), ['saved', 'alternative', 'quality-issue', 'missing', 'not-aired', 'unknown']);
    assert.deepEqual(items.map(item => item.count), [4, 0, 0, 2, 0, 0]);
});

test('総話数が不明なら欠番の判定範囲を明示する', () => {
    assert.equal(view.seriesCollectionTotalText({ totalEpisodes: 12 }), '全 12 話');
    assert.equal(view.seriesCollectionTotalText({ totalEpisodes: null }), '総話数不明 (欠番は既知の録画の範囲で判定)');
});

test('再放送候補の表示は番組名と放送時刻を並べる (日時の整形は差し替えられる)', () => {
    const text = view.seriesCollectionReplacementText(
        { programId: 1, channelId: 2, name: '作品 #3', startAt: 1000, endAt: 2000 },
        value => `t${value}`,
    );
    assert.equal(text, '作品 #3 (t1000)');
});
