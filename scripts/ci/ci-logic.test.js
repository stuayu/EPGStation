'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { detectChanges, parsePaths } = require('./detect-changes');
const { evaluateGate, expectedJobs } = require('./gate');

test('共有 API や lockfile、workflow、scripts は全対象', () => {
    for (const file of ['api.yml', 'api.d.ts', 'client/package-lock.json', '.github/workflows/ci.yml', 'scripts/foo.js']) {
        assert.deepEqual(detectChanges([file]), { web: true, android: true, ios: true, sidecar: true, docker: true });
    }
});
test('クライアントの変更は Web とそれを利用するアプリと Docker に波及する', () => {
    assert.deepEqual(detectChanges(['client/src/main.ts']), { web: true, android: true, ios: true, sidecar: false, docker: true });
});
test('クライアントが直接 import する src の変更は Web とアプリにも波及する', () => {
    for (const file of ['src/util/DateUtil.ts', 'src/model/Foo.ts']) {
        assert.deepEqual(detectChanges([file]), { web: true, android: true, ios: true, sidecar: false, docker: true });
    }
    assert.deepEqual(detectChanges(['src/index.ts']), { web: true, android: false, ios: false, sidecar: false, docker: true });
});
test('固有ディレクトリの変更を対応する対象に限定する', () => {
    assert.deepEqual(detectChanges(['mobile/android/app/src/Main.kt']), { web: false, android: true, ios: false, sidecar: false, docker: false });
    assert.deepEqual(detectChanges(['mobile/ios/App.swift', 'dlna-sidecar/app.py']), { web: false, android: false, ios: true, sidecar: true, docker: true });
});
test('不明な変更は安全側ですべて実行し、文書だけなら不要', () => {
    assert.ok(Object.values(detectChanges(['unknown.file'])).every(Boolean));
    assert.ok(Object.values(detectChanges(['doc/example.md'])).every(value => !value));
});
test('UI テストだけの変更も Web 成果物を用意する', () => {
    for (const file of ['test/e2e/ui.spec.js', 'test/visual/settings.png']) {
        assert.deepEqual(detectChanges([file]), { web: true, android: false, ios: false, sidecar: false, docker: false });
    }
});
test('NUL 区切りのファイル名をそのまま扱う', () => {
    assert.deepEqual(parsePaths('a b\0line\nb\0'), ['a b', 'line\nb']);
});
test('必須ジョブの成功と任意ジョブの意図した省略だけを許可する', () => {
    const expected = { changes: 'required', web: 'optional-skip' };
    assert.deepEqual(evaluateGate({ changes: { result: 'success' }, web: { result: 'skipped' } }, expected), []);
    for (const result of ['skipped', 'failure', 'cancelled']) {
        assert.notEqual(evaluateGate({ changes: { result }, web: { result: 'success' } }, expected).length, 0);
    }
    assert.notEqual(evaluateGate({ changes: { result: 'success' }, web: { result: 'failure' } }, expected).length, 0);
    assert.notEqual(evaluateGate({ changes: { result: 'success' } }, expected).length, 0);
    assert.notEqual(evaluateGate({ changes: { result: 'success' } }, { changes: 'unknown' }).length, 0);
});

const outputNames = ['duplicate', 'full', 'web', 'android', 'ios', 'sidecar', 'docker'];
const contexts = [
    { eventName: 'pull_request', ref: 'refs/pull/1/merge' },
    { eventName: 'push', ref: 'refs/heads/main' },
    { eventName: 'push', ref: 'refs/heads/feature/x' },
    { eventName: 'workflow_dispatch', ref: 'refs/heads/feature/x' },
];
test('gate の期待値は ci.yml の各 job の if と全組み合わせで一致する', () => {
    const yaml = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../.github/workflows/ci.yml'), 'utf8');
    const jobs = ['test', 'web', 'ui-test', 'build', 'android', 'ios', 'sidecar', 'docker'];
    const conditions = Object.fromEntries(
        jobs.map(job => {
            const body = yaml.match(new RegExp(`\\n  ${job}:\\n([\\s\\S]*?)(?=\\n  [a-z-]+:\\n|$)`))[1];
            const raw = body.match(/^    if: (.+)$/m)[1].replace(/^\$\{\{\s*|\s*\}\}$/g, '');
            assert.match(raw, /^[\w\s.'!=&|()/-]+$/, job);
            return [job, raw];
        }),
    );
    for (const context of contexts) {
        for (let bits = 0; bits < 1 << outputNames.length; bits++) {
            const outputs = Object.fromEntries(outputNames.map((name, i) => [name, String(Boolean(bits & (1 << i)))]));
            // detect step が出し得ない値は対象外 (duplicate は作業ブランチの push だけ、main と手動は full)
            if (outputs.duplicate === 'true' && context !== contexts[2]) continue;
            if ((outputs.full === 'true') !== (context === contexts[1] || context === contexts[3])) continue;
            const github = { event_name: context.eventName, ref: context.ref };
            const expected = expectedJobs(outputs, context);
            for (const job of jobs) {
                const runs = Function('github', 'needs', `return (${conditions[job]})`)(github, { changes: { outputs } });
                assert.equal(expected[job], runs ? 'required' : 'optional-skip', `${job} ${JSON.stringify({ context, outputs })}`);
            }
        }
    }
});
test('PR と main は duplicate と言われても検査の省略を認めない', () => {
    for (const context of contexts.slice(0, 2)) {
        const expected = expectedJobs({ duplicate: 'true', full: 'false' }, context);
        for (const job of ['governance', 'test', 'web', 'ui-test', 'build']) assert.equal(expected[job], 'required', job);
    }
});
test('CI Gate の名前は PR と main だけが名乗る', () => {
    const yaml = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../.github/workflows/ci.yml'), 'utf8');
    const name = yaml.match(/name: \$\{\{ (.*'CI Gate \(branch\)') \}\}/)[1];
    const names = contexts.map(c => Function('github', `return ${name}`)({ event_name: c.eventName, ref: c.ref }));
    assert.deepEqual(names, ['CI Gate', 'CI Gate', 'CI Gate (branch)', 'CI Gate (branch)']);
});

const { applyCapacityTolerance } = require('./gate');
const neverStarted = name => ({ name, conclusion: 'cancelled', runner_name: '', steps: [], labels: ['macos-latest'] });
test('macOS runner が割り当てられず動かなかった job だけを、検査できなかったものとして許す', () => {
    const needs = { ios: { result: 'cancelled' }, build: { result: 'cancelled' }, test: { result: 'success' } };
    const jobs = [
        neverStarted('ios / ios'),
        { name: 'build / build (ubuntu-latest, X64)', conclusion: 'success', runner_name: 'GitHub Actions 1', steps: [{}], labels: ['ubuntu-latest'] },
        neverStarted('build / build (macOS-latest, ARM64)'),
    ];
    const result = applyCapacityTolerance(needs, jobs);
    assert.equal(result.needs.ios.result, 'success');
    assert.equal(result.needs.build.result, 'success');
    assert.equal(result.notes.length, 2);
});
test('gate の実行でも、abandoned のときに job 一覧を読んで判定する', () => {
    const source = require('node:fs').readFileSync(require('node:path').join(__dirname, 'gate.js'), 'utf8');
    assert.match(source, /Object\.values\(needs\)\.some\(isUnfinished\)/);
});
test('xcode ラベルの runner の未割り当ても許し、Linux の未割り当ては許さない', () => {
    const run = label => applyCapacityTolerance({ 'ui-test': { result: 'abandoned' } }, [{ ...neverStarted('ui-test / ui'), labels: [label] }]).needs['ui-test'].result;
    assert.equal(run('xcode-27'), 'success');
    assert.equal(run('ubuntu-latest'), 'abandoned');
});
test('needs の結果が abandoned でも、未割り当ての job は許し、失敗が混じれば許さない', () => {
    const needs = { ios: { result: 'abandoned' }, build: { result: 'abandoned' } };
    const failed = { name: 'build / build (windows-latest, X64)', conclusion: 'failure', runner_name: 'GitHub Actions 1', steps: [{}], labels: ['windows-latest'] };
    const result = applyCapacityTolerance(needs, [neverStarted('ios / ios'), neverStarted('build / build (macOS-latest, ARM64)'), failed]);
    assert.equal(result.needs.ios.result, 'success');
    assert.equal(result.needs.build.result, 'abandoned');
});
test('実行が始まった job の失敗・停止、別の脚の失敗、macOS 以外のキャンセルは許さない', () => {
    const cancelled = { ios: { result: 'cancelled' } };
    const ran = { ...neverStarted('ios / ios'), steps: [{ name: 'Checkout' }] };
    const assigned = { ...neverStarted('ios / ios'), runner_name: 'GitHub Actions 5' };
    const linux = { ...neverStarted('ios / ios'), labels: ['ubuntu-latest'] };
    for (const job of [ran, assigned, linux]) assert.equal(applyCapacityTolerance(cancelled, [job]).needs.ios.result, 'cancelled');
    const failedLeg = [neverStarted('build / build (macOS-latest, ARM64)'), { name: 'build / build (windows-latest, X64)', conclusion: 'failure', steps: [{}], labels: ['windows-latest'] }];
    assert.equal(applyCapacityTolerance({ build: { result: 'cancelled' } }, failedLeg).needs.build.result, 'cancelled');
    assert.equal(applyCapacityTolerance({ ios: { result: 'failure' } }, [neverStarted('ios / ios')]).needs.ios.result, 'failure');
    assert.equal(applyCapacityTolerance(cancelled, null).needs.ios.result, 'cancelled');
    assert.equal(applyCapacityTolerance(cancelled, []).needs.ios.result, 'cancelled');
});

test('runner 未割り当ての macOS job だけが残る run は再利用の候補にし、失敗した job があれば候補にしない', () => {
    const { resolveRun } = require('./artifact-resolve');
    const run = { id: 1, head_sha: 'a', event: 'push', head_branch: 'main', status: 'completed', conclusion: 'failure', head_repository: { full_name: 'o/r' }, path: '.github/workflows/ci.yml' };
    const gate = { name: 'CI Gate', conclusion: 'success', steps: [{ name: 'Check required jobs including governance and UI', conclusion: 'success' }] };
    const resolve = jobs => resolveRun({ run, jobs: { jobs }, artifacts: { artifacts: [{ name: 'x', expired: false }] }, sha: 'a', repository: 'o/r', names: ['x'] });
    assert.equal(resolve([gate, neverStarted('ios / ios')]).reusable, true);
    assert.equal(resolve([gate, neverStarted('ios / ios'), { name: 'ui-test / ui', conclusion: 'failure', steps: [{}], labels: ['xcode-27'] }]).reusable, false);
    assert.equal(resolve([gate]).reusable, false);
});
