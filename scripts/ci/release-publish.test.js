'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { equalAssets, makeLatest, publish, prepareAssets } = require('./release-publish');
const { makeCandidate } = require('../../test/ut/release-fixture');

const hashOf = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function tempDir(t, prefix) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}
function assetsDir(t) {
    const dir = tempDir(t, 'publish-assets-');
    fs.writeFileSync(path.join(dir, 'EPGStation-ubuntu-latest.7z'), 'one');
    fs.writeFileSync(path.join(dir, 'Mirakurun-ubuntu-latest.7z'), 'two');
    return dir;
}
/**
 * GitHub の状態を持つ fake。calls で呼び出し順を確認する。
 */
function fakeGitHub({ release = null, tags = ['2.16.0-stuayu-260901'], tamper = false, stayDraft = false } = {}) {
    // 呼び出し側のオブジェクトを書き換えないよう複製して持つ。
    const state = { release: release && { ...release }, calls: [], latest: undefined, prerelease: undefined };
    const github = {
        listTags() { return tags; },
        findRelease(tag) { return state.release && state.release.tag_name === tag ? { ...state.release, assets: state.release.assets } : null; },
        createDraft(tag, files, options) {
            state.calls.push('createDraft');
            state.prerelease = options.prerelease;
            state.release = { tag_name: tag, draft: true, assets: files.map(file => ({ name: path.basename(file), file })) };
        },
        assetHashes(release) {
            state.calls.push('assetHashes');
            const hashes = Object.fromEntries(release.assets.map(asset => [asset.name, asset.file ? hashOf(asset.file) : asset.hash]));
            if (tamper) hashes[Object.keys(hashes)[0]] = 'f'.repeat(64);
            return hashes;
        },
        uploadAssets(tag, files) {
            state.calls.push('uploadAssets');
            state.release.assets = [...state.release.assets, ...files.map(file => ({ name: path.basename(file), file }))];
        },
        publish(tag, { latest }) {
            state.calls.push('publish');
            state.latest = latest;
            if (!stayDraft) state.release.draft = false;
        },
    };
    return { github, state };
}

test('資産の名前とハッシュが全て一致するかだけを見る', () => {
    assert.equal(equalAssets({ a: '1', b: '2' }, { b: '2', a: '1' }), true);
    assert.equal(equalAssets({ a: '1' }, { a: '2' }), false);
    assert.equal(equalAssets({ a: '1' }, { a: '1', b: '2' }), false);
});
test('latest は既存の正式タグ全部と版比較する (プレリリースは常に false)', () => {
    const tags = ['2.14.0', '2.15.0-stuayu-260101', '2.17.0-stuayu-rc.1', '2.16.0-stuayu-260101'];
    assert.equal(makeLatest('2.15.0-stuayu-260102', tags), false);
    assert.equal(makeLatest('2.16.0-stuayu-260102', tags), true);
    assert.equal(makeLatest('2.18.0-stuayu-rc.1', tags), false);
    assert.throws(() => makeLatest('2.14.0', tags));
});
test('upstream 形式のタグは GitHub に触る前に拒否する', t => {
    const { github, state } = fakeGitHub();
    assert.throws(() => publish('owner/repo', 'v2.14.0', assetsDir(t), github), /only stuayu/);
    assert.deepEqual(state.calls, []);
});
test('新規の正式版は下書きで資産を検証してから公開し、latest を版比較で決める', t => {
    const { github, state } = fakeGitHub({ tags: ['2.16.0-stuayu-260901', '2.17.0-stuayu-261013'] });
    assert.deepEqual(publish('owner/repo', '2.18.0-stuayu-261101', assetsDir(t), github), { action: 'published', latest: true });
    assert.deepEqual(state.calls, ['createDraft', 'assetHashes', 'publish']);
    assert.equal(state.prerelease, false);
});
test('プレリリースは prerelease で作り latest を付けない', t => {
    const { github, state } = fakeGitHub();
    publish('owner/repo', '2.18.0-stuayu-rc.1', assetsDir(t), github);
    assert.equal(state.prerelease, true);
    assert.equal(state.latest, false);
});
test('下書きの資産が一致しなければ公開せず下書きを残す', t => {
    const { github, state } = fakeGitHub({ tamper: true });
    assert.throws(() => publish('owner/repo', '2.18.0-stuayu-261101', assetsDir(t), github), /draft remains unpublished/);
    assert.equal(state.calls.includes('publish'), false);
    assert.equal(state.release.draft, true);
});
test('公開済みで資産が同じなら何もしない、違えば失敗する', t => {
    const dir = assetsDir(t);
    const same = { tag_name: '2.18.0-stuayu-261101', draft: false, assets: ['EPGStation-ubuntu-latest.7z', 'Mirakurun-ubuntu-latest.7z'].map(name => ({ name, hash: hashOf(path.join(dir, name)) })) };
    const ok = fakeGitHub({ release: same });
    assert.deepEqual(publish('owner/repo', '2.18.0-stuayu-261101', dir, ok.github), { action: 'unchanged' });
    assert.deepEqual(ok.state.calls, ['assetHashes']);
    const differ = { ...same, assets: same.assets.map(asset => ({ ...asset, hash: 'e'.repeat(64) })) };
    assert.throws(() => publish('owner/repo', '2.18.0-stuayu-261101', dir, fakeGitHub({ release: differ }).github), /differ/);
});
test('IPA 無しで公開済みなら、他の資産が一致するときだけ IPA を追加する', t => {
    const dir = assetsDir(t);
    const published = { tag_name: '2.18.0-stuayu-261101', draft: false, assets: ['EPGStation-ubuntu-latest.7z', 'Mirakurun-ubuntu-latest.7z'].map(name => ({ name, hash: hashOf(path.join(dir, name)) })) };
    fs.writeFileSync(path.join(dir, 'EPGStation-ios-unsigned.ipa'), 'ipa');
    const ok = fakeGitHub({ release: published });
    assert.deepEqual(publish('owner/repo', '2.18.0-stuayu-261101', dir, ok.github), { action: 'added' });
    assert.deepEqual(ok.state.calls, ['assetHashes', 'uploadAssets', 'assetHashes']);
    const differ = { ...published, assets: published.assets.map(asset => ({ ...asset, hash: 'e'.repeat(64) })) };
    const ng = fakeGitHub({ release: differ });
    assert.throws(() => publish('owner/repo', '2.18.0-stuayu-261101', dir, ng.github), /differ/);
    assert.equal(ng.state.calls.includes('uploadAssets'), false);
});
test('公開済みに必須の資産が足りなければ追加せず失敗する', t => {
    const dir = assetsDir(t);
    const name = 'EPGStation-ubuntu-latest.7z';
    const partial = fakeGitHub({ release: { tag_name: '2.18.0-stuayu-261101', draft: false, assets: [{ name, hash: hashOf(path.join(dir, name)) }] } });
    assert.throws(() => publish('owner/repo', '2.18.0-stuayu-261101', dir, partial.github), /differ/);
    assert.equal(partial.state.calls.includes('uploadAssets'), false);
});
test('残っている下書きが同じ資産なら検証して公開し、違えば手動確認を求める', t => {
    const dir = assetsDir(t);
    const draft = { tag_name: '2.18.0-stuayu-261101', draft: true, assets: ['EPGStation-ubuntu-latest.7z', 'Mirakurun-ubuntu-latest.7z'].map(name => ({ name, hash: hashOf(path.join(dir, name)) })) };
    const ok = fakeGitHub({ release: draft });
    publish('owner/repo', '2.18.0-stuayu-261101', dir, ok.github);
    assert.deepEqual(ok.state.calls, ['assetHashes', 'publish']);
    const other = fakeGitHub({ release: { ...draft, assets: draft.assets.map(asset => ({ ...asset, hash: 'd'.repeat(64) })) } });
    assert.throws(() => publish('owner/repo', '2.18.0-stuayu-261101', dir, other.github), /inspect manually/);
    assert.equal(other.state.calls.includes('publish'), false);
});
test('公開後に下書きのままなら成功扱いにしない', t => {
    const { github } = fakeGitHub({ stayDraft: true });
    assert.throws(() => publish('owner/repo', '2.18.0-stuayu-261101', assetsDir(t), github), /could not be confirmed/);
});
test('6 本の 7z を OS 別に重複なく集め、manifest のハッシュと一致させる', t => {
    const root = makeCandidate(t).root;
    const out = path.join(tempDir(t, 'publish-out-'), 'assets');
    const names = prepareAssets(root, out);
    assert.equal(names.length, 6);
    assert.equal(new Set(names).size, 6);
    assert.deepEqual(fs.readdirSync(out).sort(), names);
    assert.throws(() => prepareAssets(root, out), /must be empty/);
});
