'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { classify, compare } = require('./release-version');
const { verifyArtifact } = require('./artifact-verify');
const { BUILD_TARGETS } = require('./release-expected');

/** 公開後に足してよい資産。macOS ランナーが取れず無しで公開した場合に、後の再実行で追加する。 */
const OPTIONAL_ASSETS = ['EPGStation-ios-unsigned.ipa', 'EPGStation-macOS-latest.7z', 'Mirakurun-macOS-latest.7z'];

/**
 * ファイルの SHA-256 (16 進) を返す。大きなアーカイブを読み込まないよう分割して読む。
 *
 * @param {string} file
 * @return {string}
 */
function sha256File(file) {
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(file, 'r');
    try {
        const buffer = Buffer.allocUnsafe(1024 * 1024);
        let bytes;
        while ((bytes = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, bytes));
    } finally {
        fs.closeSync(fd);
    }
    return hash.digest('hex');
}

/**
 * ディレクトリ直下のファイル名と SHA-256 の対応を作る。サブディレクトリは例外にする。
 *
 * @param {string} dir
 * @return {Record<string, string>}
 */
function inventory(dir) {
    return Object.fromEntries(fs.readdirSync(dir).sort().map(name => {
        const file = path.join(dir, name);
        if (!fs.statSync(file).isFile()) throw new Error(`Unexpected asset: ${name}`);
        return [name, sha256File(file)];
    }));
}

/**
 * 資産の名前とハッシュが全て一致するか (順序は問わない)。
 *
 * @param {Record<string, string>} expected
 * @param {Record<string, string>} actual
 * @return {boolean}
 */
function equalAssets(expected, actual) {
    const a = Object.keys(expected).sort();
    const b = Object.keys(actual).sort();
    return a.length === b.length && a.every((name, i) => name === b[i] && expected[name] === actual[name]);
}

/**
 * タグが最新の正式版か。既存の正式タグ全部と版比較する (プレリリースは常に false)。
 *
 * @param {string} tag
 * @param {string[]} tags リポジトリの全タグ名
 * @return {boolean}
 */
function makeLatest(tag, tags) {
    if (!classify(tag).valid) throw new Error('Unsupported release tag');
    return !classify(tag).prerelease && tags.filter(t => classify(t).valid && !classify(t).prerelease).every(t => compare(tag, t) >= 0);
}

function gh(args, options = {}) {
    return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024, ...options });
}

/**
 * GitHub 操作の実装 (gh CLI)。publish() はこの形のオブジェクトを受け取るので、単体テストでは差し替える。
 *
 * @param {string} repository owner/name
 * @return {object}
 */
function createGitHub(repository) {
    return {
        listTags() {
            return JSON.parse(gh(['api', '--paginate', '--slurp', `repos/${repository}/tags?per_page=100`])).flat().map(item => item.name);
        },
        findRelease(tag) {
            // 下書きも一覧に現れる (書き込み権限があるとき)。
            const found = JSON.parse(gh(['api', '--paginate', '--slurp', `repos/${repository}/releases?per_page=100`])).flat().filter(release => release.tag_name === tag);
            if (found.length > 1) throw new Error(`Multiple releases exist for ${tag}`);
            return found[0] || null;
        },
        createDraft(tag, files, { prerelease }) {
            const args = ['release', 'create', tag, ...files, '--repo', repository, '--verify-tag', '--draft', '--title', tag, '--generate-notes'];
            if (prerelease) args.push('--prerelease');
            gh(args);
        },
        assetHashes(release) {
            // 公開済み・下書きの資産を実際にダウンロードして SHA-256 を求める (名前ではなく中身で照合する)。
            const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-assets-'));
            try {
                const hashes = {};
                for (const asset of release.assets || []) {
                    if (asset.name !== path.basename(asset.name)) throw new Error(`Unexpected asset name: ${asset.name}`);
                    const file = path.join(dir, asset.name);
                    const fd = fs.openSync(file, 'w');
                    try {
                        gh(['api', '-H', 'Accept: application/octet-stream', `repos/${repository}/releases/assets/${asset.id}`], { stdio: ['ignore', fd, 'pipe'] });
                    } finally {
                        fs.closeSync(fd);
                    }
                    hashes[asset.name] = sha256File(file);
                    fs.rmSync(file, { force: true });
                }
                return hashes;
            } finally {
                fs.rmSync(dir, { recursive: true, force: true });
            }
        },
        uploadAssets(tag, files) {
            // --clobber は付けない (公開済みの資産を置き換えない)。
            gh(['release', 'upload', tag, ...files, '--repo', repository]);
        },
        publish(tag, { latest }) {
            gh(['release', 'edit', tag, '--repo', repository, '--draft=false', `--latest=${latest}`]);
        },
    };
}

/**
 * タグの Release を作る。下書きで資産を検証してから公開する。
 * - 公開済みで資産の名前とハッシュが全て同じなら何もしない。
 *   公開済みの資産が全て一致し、足りないのが OPTIONAL_ASSETS だけならそれを追加する。それ以外の違いは失敗。
 * - 下書きが残っていて資産が同じなら、その下書きを検証して公開する。違えば失敗 (手動確認)。
 * - 資産の検証に失敗したら下書きのまま残し、公開しない。
 *
 * @param {string} repository owner/name
 * @param {string} tag
 * @param {string} dir 公開する資産を置いたディレクトリ (直下のファイルだけ)
 * @param {object} [github] createGitHub() と同じ形のオブジェクト
 * @return {{ action: string, latest?: boolean }}
 */
function publish(repository, tag, dir, github = createGitHub(repository)) {
    const type = classify(tag);
    if (!type.valid) throw new Error(`Unsupported release tag: only stuayu tags can be released (${tag})`);
    const expected = inventory(dir);
    if (!Object.keys(expected).length) throw new Error('No release assets');
    let release = github.findRelease(tag);
    if (release && !release.draft) {
        const actual = github.assetHashes(release);
        if (equalAssets(expected, actual)) {
            console.log('Published release already has identical assets; nothing to do');
            return { action: 'unchanged' };
        }
        const missing = Object.keys(expected).filter(name => !(name in actual));
        const addable = missing.length > 0
            && missing.every(name => OPTIONAL_ASSETS.includes(name))
            && Object.keys(actual).every(name => expected[name] === actual[name]);
        if (!addable) throw new Error('Published release assets differ from the verified artifacts');
        github.uploadAssets(tag, missing.map(name => path.join(dir, name)));
        if (!equalAssets(expected, github.assetHashes(github.findRelease(tag)))) throw new Error('Added asset verification failed');
        console.log(`Added missing assets to the published release: ${missing.join(', ')}`);
        return { action: 'added' };
    }
    const latest = makeLatest(tag, github.listTags());
    if (release) {
        if (!equalAssets(expected, github.assetHashes(release))) throw new Error('Existing draft has different assets; inspect manually before retrying');
    } else {
        github.createDraft(tag, Object.keys(expected).map(name => path.join(dir, name)), { prerelease: type.prerelease });
        release = github.findRelease(tag);
        if (!release || !release.draft) throw new Error('Draft was not created');
        if (!equalAssets(expected, github.assetHashes(release))) throw new Error('Draft asset verification failed; draft remains unpublished');
    }
    github.publish(tag, { latest });
    const after = github.findRelease(tag);
    if (!after || after.draft) throw new Error('Publish could not be confirmed');
    console.log(`Published verified release (latest=${latest})`);
    return { action: 'published', latest };
}

/**
 * 候補またはこの run の release-<os> artifact を検査し、公開用の 6 本の 7z を 1 つのディレクトリへ集める。
 * 資産名は OS ごとに重複しない (EPGStation-<os>.7z / Mirakurun-<os>.7z)。
 *
 * @param {string} root artifact を展開したディレクトリ
 * @param {string} outDir 出力先 (空であること)
 * @return {string[]} 集めた資産名
 */
function prepareAssets(root, outDir, { macosMissing = false } = {}) {
    const dirs = fs.readdirSync(root).filter(name => name.startsWith('release-')).sort();
    // macOS の runner が割り当てられなかったときだけ、macOS 版が無いことを許す
    const want = Object.keys(BUILD_TARGETS).filter(label => !(macosMissing && label === 'macOS-latest')).map(label => `release-${label}`).sort();
    if (JSON.stringify(dirs) !== JSON.stringify(want)) throw new Error(`Unexpected release artifact set: ${dirs.join(', ')}`);
    if (fs.existsSync(outDir) && fs.readdirSync(outDir).length) throw new Error('Output directory must be empty');
    fs.mkdirSync(outDir, { recursive: true });
    const copied = [];
    for (const dirName of dirs) {
        const dir = path.join(root, dirName);
        verifyArtifact(dir);
        const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'build-manifest.json'), 'utf8'));
        for (const name of Object.keys(manifest.deterministic.archives).sort()) {
            if (copied.includes(name)) throw new Error(`Duplicate asset name: ${name}`);
            fs.copyFileSync(path.join(dir, name), path.join(outDir, name));
            if (sha256File(path.join(outDir, name)) !== manifest.deterministic.archives[name]) throw new Error(`Copied asset differs from manifest: ${name}`);
            copied.push(name);
        }
    }
    return copied.sort();
}

if (require.main === module) {
    const [command, ...args] = process.argv.slice(2);
    try {
        if (command === 'prepare' && args.length === 2) console.log(JSON.stringify(prepareAssets(args[0], args[1], { macosMissing: process.env.MACOS_MISSING === 'true' })));
        else if (command === 'publish' && args.length === 3) publish(args[0], args[1], args[2]);
        else throw new Error('Usage: release-publish.js prepare <root> <outDir> | publish <repository> <tag> <dir>');
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
module.exports = { inventory, equalAssets, makeLatest, publish, prepareAssets, createGitHub };
