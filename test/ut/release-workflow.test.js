'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '../..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const revision = read('.github/mirakurun-revision').trim();
const lock = JSON.parse(read('package-lock.json'));
const build = read('.github/workflows/_build.yml');
const install = read('.github/actions/node-install/action.yml');

test('Mirakurun の固定 revision が lock と共通ビルドに使われる', () => {
    assert.match(revision, /^[0-9a-f]{40}$/);
    assert.ok(lock.packages['node_modules/mirakurun'].resolved.endsWith(`#${revision}`));
    assert.match(build, /EPGStation\/\.github\/mirakurun-revision/);
    assert.match(build, /repository: stuayu\/Mirakurun/);
    assert.match(build, /ref: \$\{\{ steps\.revision\.outputs\.revision \}\}/);
    assert.doesNotMatch(build, /ref:\s*stuayu-main/);
    assert.match(build, /working-directory: Mirakurun[\s\S]*?npm ci --timing/);
    assert.match(build, /id: revision\b/);
});

test('全 workflow の Mirakurun 取得は固定 revision の step output だけを使う', () => {
    const names = fs.readdirSync(path.join(root, '.github/workflows')).filter(name => name.endsWith('.yml'));
    assert.ok(names.includes('_build.yml'));
    for (const name of names) {
        const workflow = read(`.github/workflows/${name}`);
        assert.doesNotMatch(workflow, /ref:\s*stuayu-main/, name);
        if (/repository:\s*stuayu\/Mirakurun/.test(workflow)) {
            assert.match(workflow, /ref: \$\{\{ steps\.revision\.outputs\.revision \}\}/, name);
        }
    }
});

test('CI と Release の再ビルドは同じ固定 revision のビルドを呼ぶ', () => {
    for (const name of ['ci.yml', 'release.yml']) {
        const workflow = read(`.github/workflows/${name}`);
        assert.match(workflow, /uses: \.\/\.github\/workflows\/_build\.yml/);
        assert.match(workflow, /web-artifact: web-dist/);
    }
    assert.match(read('.github/workflows/release.yml'), /ref: \$\{\{ needs\.validate\.outputs\.sha \}\}/);
});

test('3 OS の依存を lifecycle script 有効でインストールし追跡ファイルの変更を検査する', () => {
    assert.deepEqual(
        [...build.matchAll(/^\s+- os: (\S+)$/gm)].map(m => m[1]).sort(),
        ['macOS-latest', 'ubuntu-latest', 'windows-latest'],
    );
    assert.match(build, /uses: \.\/EPGStation\/\.github\/actions\/node-install/);
    assert.match(install, /npm ci --timing/);
    assert.doesNotMatch(install, /--ignore-scripts/);
    assert.match(build, /npm run build-server/);
    assert.match(build, /test -z "\$\(git status --porcelain --untracked-files=no\)"/);
});

test('配布成果物は両アーカイブと manifest・チェックサムを含み秘密情報を除外する', () => {
    assert.match(build, /7z a[^\n]*EPGStation-\$OS_NAME\.7z" \.\/EPGStation[^\n]*-xr!\.git[^\n]*-x!EPGStation\/config\/config\.yml/);
    assert.match(build, /7z a[^\n]*Mirakurun-\$OS_NAME\.7z" \.\/Mirakurun[^\n]*-xr!\.git[^\n]*-x!Mirakurun\/config\/config\.yml/);
    assert.match(build, /create-build-manifest\.js/);
    assert.match(build, /name: release-\$\{\{ matrix\.os \}\}/);
    for (const file of ['EPGStation-${{ matrix.os }}.7z', 'Mirakurun-${{ matrix.os }}.7z', 'build-manifest.json', 'SHA256SUMS']) {
        assert.ok(build.includes(file), `${file} が成果物に必要`);
    }
    assert.match(build, /if-no-files-found: error/);
});
