'use strict';
// 共有キャッシュの検査と、Release の再利用経路の条件を固定する。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..', '..');
const script = path.join(root, '.github/actions/node-install/verify-modules.js');
const { compareLock } = require(script);
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

/** lock と node_modules の組を一時ディレクトリへ作る。 */
function fixture(t, lock, hidden, files = Object.keys(hidden)) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgs-modules-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.mkdirSync(path.join(dir, 'node_modules'));
    fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ packages: { '': {}, ...lock } }));
    fs.writeFileSync(path.join(dir, 'node_modules/.package-lock.json'), JSON.stringify({ packages: hidden }));
    for (const name of files) {
        fs.mkdirSync(path.join(dir, name), { recursive: true });
        fs.writeFileSync(path.join(dir, name, 'package.json'), '{}');
    }
    return dir;
}
const a = { version: '1.0.0', resolved: 'https://example.invalid/a.tgz', integrity: 'sha512-a' };
const A = 'node_modules/a';

test('復元した node_modules は lock と一致するときだけ使う', t => {
    assert.deepEqual(compareLock(fixture(t, { [A]: a }, { [A]: a })), []);
    assert.deepEqual(compareLock(fixture(t, { [A]: { ...a, version: '1.0.1' } }, { [A]: a })), [`differs: ${A}`]);
    assert.deepEqual(compareLock(fixture(t, { [A]: { ...a, resolved: 'git+ssh://x#1' } }, { [A]: a })), [`differs: ${A}`]);
    assert.deepEqual(compareLock(fixture(t, { [A]: { ...a, integrity: 'sha512-b' } }, { [A]: a })), [`differs: ${A}`]);
    assert.deepEqual(compareLock(fixture(t, { [A]: a }, {})), [`missing: ${A}`]);
    assert.deepEqual(compareLock(fixture(t, {}, { [A]: a })), [`unexpected: ${A}`]);
    assert.deepEqual(compareLock(fixture(t, { [A]: a }, { [A]: a }, [])), [`no files: ${A}`]);
    assert.deepEqual(compareLock(fixture(t, { [A]: { ...a, optional: true } }, {})), []);
});
test('検査が落ちたら終了コードで知らせる (壊れた復元・記録の欠落)', t => {
    const run = cwd => spawnSync(process.execPath, [script], { cwd }).status;
    const ok = fixture(t, { [A]: a }, { [A]: a });
    assert.equal(run(ok), 0);
    fs.mkdirSync(path.join(ok, 'node_modules/better-sqlite3'));
    assert.equal(run(ok), 1);
    const broken = fixture(t, { [A]: a }, { [A]: a });
    fs.rmSync(path.join(broken, 'node_modules/.package-lock.json'));
    assert.equal(run(broken), 1);
});
test('node_modules のキーは完全一致だけで、ref や run に依存せず Release からも読める', () => {
    const action = read('.github/actions/node-install/action.yml');
    const key = action.match(/modules-key=.*/)[0];
    for (const part of ['ImageOS', 'RUNNER_ARCH', 'node -v', 'npm -v', 'MODULES_HASH']) assert.ok(key.includes(part), part);
    assert.doesNotMatch(key, /GITHUB_REF|GITHUB_RUN|GITHUB_SHA/);
    assert.doesNotMatch(action, /^\s+restore-keys:/m);
    for (const name of ['package-lock.json', 'package.json', '.npmrc']) assert.match(action.match(/MODULES_HASH:.*/)[0], new RegExp(name.replace('.', '\\.')));
});
test('npm ci を使う workflow は共通の node-install を通す', () => {
    const dir = path.join(root, '.github/workflows');
    for (const name of fs.readdirSync(dir)) assert.doesNotMatch(fs.readFileSync(path.join(dir, name), 'utf8'), /run: npm ci|^\s+npm ci/m, name);
});
test('Release の再利用経路は、skipped の job の先でも公開まで進む', () => {
    const release = read('.github/workflows/release.yml');
    const job = name => release.split(`\n  ${name}:\n`)[1].split(/\n  [a-z][\w-]*:\n/)[0];
    for (const name of ['docker-publish', 'publish']) assert.match(job(name), /^    if: \$\{\{ !cancelled\(\) && /m, name);
    assert.match(job('verify'), /^    if: always\(\)/m);
    // 再ビルドの経路では、検査が成功するまで何も公開しない
    assert.match(job('verify'), /needs\.build\.result == 'success' && needs\.test\.result == 'success'/);
    for (const name of ['docker-publish', 'publish']) assert.match(job(name), /needs\.verify\.result == 'success'/);
});
test('iOS の smoke test は別 job で、同じ run が登録したアプリを検査する', { skip: process.platform === 'win32' }, t => {
    const ios = read('.github/workflows/_ios.yml');
    assert.match(ios, /\n  smoke:\n/);
    for (const name of ['ci.yml', 'nightly.yml']) assert.match(read(`.github/workflows/${name}`), /_ios\.yml\n(?: +#.*\n)? +permissions:\n +contents: read\n +actions: read/);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgs-ios-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const bin = (name, body) => fs.writeFileSync(path.join(dir, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    const run = job => {
        bin('gh', `echo "$*" >> "${dir}/calls"; case "$*" in *jobs*) echo '${job}';; *artifacts?name*) echo 42;; *) echo zip;; esac`);
        bin('ditto', 'echo "$4" > "${0%/*}/extracted"; echo x > "$4/SHA256SUMS"');
        bin('shasum', 'exit 0');
        bin('sleep', 'echo "unexpected wait" >&2; exit 9');
        fs.rmSync(path.join(dir, 'calls'), { force: true });
        const r = spawnSync('bash', [path.join(root, 'scripts/ci/ios-wait-app.sh'), path.join(dir, 'out')], { encoding: 'utf8', env: { PATH: `${dir}:${process.env.PATH}`, GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '2' } });
        return { status: r.status, calls: fs.readFileSync(path.join(dir, 'calls'), 'utf8') };
    };
    const ok = run('in_progress null success');
    assert.equal(ok.status, 0);
    assert.match(ok.calls, /attempts\/2\/jobs/);
    assert.match(ok.calls, /artifacts\/42\/zip/);
    assert.equal(run('completed failure failure').status, 1);
    assert.equal(run('completed failure null').status, 1);
    assert.equal(run('in_progress null null').status, 9);
});
