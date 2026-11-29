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
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const loaded = { exports: {} };
    moduleCache.set(absolutePath, loaded);
    const dir = path.dirname(absolutePath);
    const requireFrom = id =>
        id.startsWith('.') ? loadModule(resolveTsPath(path.resolve(dir, id))) : clientRequire(id);
    new Function('require', 'module', 'exports', outputText)(requireFrom, loaded, loaded.exports);
    return loaded.exports;
}

const { recommendEpisodeRecording, describeUnknownQualityReasons, QUALITY_REASON_LABEL } = loadModule(
    path.resolve(__dirname, '../../client/src/util/SeriesBestRecording.ts'),
);
const rec = (recordedId, qualityLevel = 'verified-normal', source = 'local', videoFiles = [{ type: 'ts' }]) => ({
    recordedId,
    qualityLevel,
    source,
    videoFiles,
});
const episode = (...recordings) => ({ broadcasts: [{ recordings }] });
test('視聴可能な録画が 1 件以下ならおすすめを表示しない', () => {
    assert.equal(recommendEpisodeRecording(episode(rec(1))), null);
    assert.equal(recommendEpisodeRecording(episode(rec(1), rec(2, 'unknown', 'local', []))), null);
});
test('同点は入力順で 1 件を選び品質理由を返す', () => {
    assert.deepEqual(recommendEpisodeRecording(episode(rec(2), rec(1))), {
        recordedId: 2,
        reason: 'ドロップログに異常なし',
    });
});
test('最上位が不明品質・異常・欠落ならおすすめを出さない', () => {
    for (const level of ['unknown', 'incomplete', 'drop-detected', 'scramble-detected']) {
        assert.equal(recommendEpisodeRecording(episode(rec(1, level), rec(2, 'unknown'))), null);
    }
});
test('外部録画も共通選別器の品質順位で選ぶ', () => {
    assert.deepEqual(recommendEpisodeRecording(episode(rec(1, 'unknown'), rec(2, 'assumed-normal', 'external'))), {
        recordedId: 2,
        reason: '異常情報なし',
    });
});
test('話数不明グループ (b: キー) の中のおすすめは同じ群の選別に留まり、話数を確定させない', () => {
    // おすすめは話数グループ内の録画どうしの比較だけで決まり、number / episodeId は null のまま変わらない
    const unknown = { episodeGroupKey: 'b:8', episodeId: null, number: null, broadcasts: [{ broadcastGroupKey: 'b:8', recordings: [rec(1), rec(2)] }] };
    assert.deepEqual(recommendEpisodeRecording(unknown), { recordedId: 1, reason: 'ドロップログに異常なし' });
});
test('正常相当は検証済み正常より下で、検証済み正常があればそちらを勧める', () => {
    assert.deepEqual(recommendEpisodeRecording(episode(rec(1, 'assumed-normal'), rec(2, 'verified-normal'))), {
        recordedId: 2,
        reason: 'ドロップログに異常なし',
    });
});
test('正常相当だけが最上位でも、再生可能な候補が 2 件あれば勧める (異常情報なしの理由を付ける)', () => {
    assert.deepEqual(recommendEpisodeRecording(episode(rec(1, 'assumed-normal'), rec(2, 'unknown'))), {
        recordedId: 1,
        reason: '異常情報なし',
    });
});
test('外部録画の品質不明は正常と断定せず、再生できない候補はおすすめの母数に入れない', () => {
    assert.equal(recommendEpisodeRecording(episode(rec(1, 'unknown', 'external'), rec(2, 'unknown'))), null);
    assert.equal(
        recommendEpisodeRecording(episode(rec(1, 'verified-normal', 'local', []), rec(2, 'assumed-normal'))),
        null,
    );
});
test('品質不明の不足理由は日本語にし、理由が無いときは判定材料不足にする', () => {
    assert.equal(describeUnknownQualityReasons(['no-drop-log', 'no-session']), 'Dropログなし・録画セッション情報なし');
    assert.equal(describeUnknownQualityReasons(['storage-offline', 'storage-offline']), '保存先オフライン');
    assert.equal(
        describeUnknownQualityReasons(['inspection-pending', 'analysis-failed', 'insufficient-evidence']),
        '品質検査待ち・ファイル解析失敗・判定材料不足',
    );
    assert.equal(describeUnknownQualityReasons(undefined), '判定材料不足');
    assert.equal(describeUnknownQualityReasons([]), '判定材料不足');
    // 品質の code は不足理由ではないので表示に使わない
    assert.equal(describeUnknownQualityReasons(['verified-normal']), '判定材料不足');
});
test('不足理由の表示名は 6 種すべてを持つ', () => {
    for (const code of [
        'no-drop-log',
        'no-session',
        'inspection-pending',
        'storage-offline',
        'analysis-failed',
        'insufficient-evidence',
    ]) {
        assert.equal(typeof QUALITY_REASON_LABEL[code], 'string', code);
        assert.notEqual(QUALITY_REASON_LABEL[code], '', code);
    }
});
