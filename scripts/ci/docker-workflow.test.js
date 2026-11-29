'use strict';
// Docker 公開経路の契約を workflow の text から固定する (push トリガーの混入、tag 無し release 呼び出し、公開順、cache mode)。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const read = name => fs.readFileSync(path.join(root, '.github/workflows', name), 'utf8');
/** 指定 job の本文 (次の 2 空白インデントの job までの行)。 */
function jobBlock(text, job) {
    const lines = text.split('\n');
    const start = lines.findIndex(line => line === `  ${job}:`);
    assert.ok(start >= 0, `job not found: ${job}`);
    const out = [];
    for (let i = start + 1; i < lines.length && !/^  [A-Za-z][\w-]*:$/.test(lines[i]); i++) out.push(lines[i]);
    return out.join('\n');
}
/** トップレベルの on: ブロック (permissions: の前まで)。 */
function onBlock(text) {
    return text.slice(text.indexOf('\non:') + 1, text.indexOf('\npermissions:'));
}

test('docker.yml は push トリガーを持たない (main とタグの公開は呼び出し元から行う)', () => {
    const docker = read('docker.yml');
    assert.doesNotMatch(onBlock(docker), /^  push:/m);
    assert.match(onBlock(docker), /^  workflow_call:/m);
});
test('release.yml は docker.yml へ tag と digest-run-id を渡し、push を渡さない', () => {
    const release = read('release.yml');
    const job = jobBlock(release, 'docker-publish');
    assert.match(job, /uses: \.\/\.github\/workflows\/docker\.yml/);
    assert.match(job, /tag: \$\{\{ needs\.validate\.outputs\.tag \}\}/);
    assert.match(job, /digest-run-id: \$\{\{ needs\.validate\.outputs\.artifact_run_id \}\}/);
    assert.doesNotMatch(job, /^\s+push:/m);
    // docker.yml の workflow_call inputs に push が無いこと (build の with: の push: true は呼び出し先への値)。
    assert.doesNotMatch(read('docker.yml').slice(0, read('docker.yml').indexOf('\npermissions:')), /^\s+push:/m);
});
test('docker.yml の build は tag 指定と digest-run-id 指定のときに再ビルドしない', () => {
    const build = jobBlock(read('docker.yml'), 'build');
    assert.match(build, /inputs\.tag == ''/);
    assert.match(build, /inputs\.digest-run-id == ''/);
});
test('docker.yml の dispatch は main 以外で push しない (拒否 job で止める)', () => {
    const docker = read('docker.yml');
    assert.match(jobBlock(docker, 'refuse'), /github\.event_name == 'workflow_dispatch' && github\.ref != 'refs\/heads\/main'/);
    assert.match(jobBlock(docker, 'build'), /github\.ref == 'refs\/heads\/main'/);
});
test('docker.yml の公開順は alpine を先に、debian (latest) を最後にする', () => {
    const docker = read('docker.yml');
    const publishStep = docker.slice(docker.indexOf('- name: Publish multi-architecture manifests'));
    assert.match(publishStep, /for distro in alpine debian; do/);
    assert.doesNotMatch(publishStep, /for distro in debian alpine/);
});
test('ci.yml は main への push で gate の成功後に main 版の digest を公開する (再ビルドしない)', () => {
    const job = jobBlock(read('ci.yml'), 'docker-publish');
    assert.match(job, /needs: gate/);
    assert.match(job, /github\.ref == 'refs\/heads\/main'/);
    assert.match(job, /needs\.gate\.result == 'success'/);
    assert.match(job, /digest-run-id: \$\{\{ github\.run_id \}\}/);
    assert.doesNotMatch(job, /push:/);
});
test('_docker.yml のキャッシュは mode=min (max は使わない)', () => {
    const docker = read('_docker.yml');
    assert.match(docker, /mode=min,scope=/);
    assert.doesNotMatch(docker, /mode=max/);
});
