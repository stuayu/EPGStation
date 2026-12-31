'use strict';
const { execFileSync } = require('node:child_process');
const { BUILD_TARGETS, DOCKER_TARGETS } = require('./release-expected');
const { neverStarted } = require('./gate');

// Release が再利用できる成果物の名前 (release-<os> と docker-digest-<distro>-<arch>)。
const REQUIRED_ARTIFACTS = [...Object.keys(BUILD_TARGETS).map(os => `release-${os}`), ...DOCKER_TARGETS.map(target => `docker-digest-${target}`)];
const CI_WORKFLOW_PATH = '.github/workflows/ci.yml';
// 一致必須: 対象 SHA・lock・ビルド設定 hash (tree から計算) と、ci.yml / _build.yml が固定する os / arch / node メジャー。
// 記録のみ (一致を要求しない): node / npm の patch と git 版。runner image の更新で変わるため再利用を妨げない。
const REQUIRED_FIELDS = ['commit', 'mirakurun', 'os', 'arch', 'nodeMajor', 'lockHashes', 'buildConfigHash'];

// 成功した run に加え、成功でない job が runner 未割り当ての macOS だけの run も候補にする (CI Gate の成功は別に要求する)
function isAcceptableConclusion(run, jobs) {
    if (run.conclusion === 'success') return true;
    if (run.conclusion !== 'failure' && run.conclusion !== 'cancelled') return false;
    const unfinished = (jobs?.jobs ?? []).filter(job => job.conclusion !== 'success' && job.conclusion !== 'skipped');
    return unfinished.length > 0 && unfinished.every(neverStarted);
}

// API 応答だけから候補を判定する。manifest の検証はダウンロード後に行う。
function resolveRun({ run, jobs, artifacts, sha, repository, now = 0, names = REQUIRED_ARTIFACTS }) {
    const workflowPath = typeof run?.path === 'string' ? run.path.split('@')[0] : '';
    if (!run || run.head_sha !== sha || run.event !== 'push' || run.head_branch !== 'main' || run.status !== 'completed' || !isAcceptableConclusion(run, jobs) || run.head_repository?.full_name !== repository || workflowPath !== CI_WORKFLOW_PATH) return { reusable: false, reason: 'run' };
    const gate = jobs?.jobs?.find?.(job => job.name === 'CI Gate' && job.conclusion === 'success');
    // 新しい必須ジョブが含まれる Gate の証拠を要求する。以前の CI 結果はそのまま再利用しない。
    if (!gate?.steps?.some(step => step.name === 'Check required jobs including governance and UI' && step.conclusion === 'success')) return { reusable: false, reason: 'gate' };
    if (!Array.isArray(artifacts?.artifacts) || names.some(name => !artifacts.artifacts.some(a => a.name === name && a.expired === false && (!a.expires_at || Date.parse(a.expires_at) > now)))) return { reusable: false, reason: 'artifacts' };
    return { reusable: true, runId: run.id };
}

/**
 * node の版からメジャー番号だけを取り出す (v24.11.0 → "24")。
 *
 * @param {unknown} node manifest の node 値
 * @return {string|null}
 */
function nodeMajorOf(node) {
    const match = /^v?(\d+)\./.exec(String(node ?? ''));
    return match ? match[1] : null;
}

/**
 * manifest の決定的な値が期待値と一致するかを判定する。
 * lockHashes は期待値に含まれるファイルだけを比べる (Mirakurun の lock は revision で決まる)。
 *
 * @param {object} manifest build-manifest.json の内容
 * @param {object} expected release-expected.expectedManifest() の戻り値
 * @return {boolean}
 */
function matchesManifest(manifest, expected) {
    const d = manifest?.deterministic;
    if (manifest?.schemaVersion !== 1 || !d || typeof d !== 'object') return false;
    const actual = { commit: d.commit, mirakurun: d.mirakurun, os: d.os, arch: d.arch, nodeMajor: nodeMajorOf(d.node), lockHashes: d.lockHashes, buildConfigHash: d.buildConfigHash };
    return REQUIRED_FIELDS.every(key => {
        const want = expected?.[key];
        if (want === undefined || want === null || want === '') return false;
        if (key === 'lockHashes') {
            const entries = Object.entries(want);
            return entries.length > 0 && entries.every(([name, value]) => value === actual.lockHashes?.[name]);
        }
        return String(want) === String(actual[key] ?? '');
    });
}
function gh(endpoint) {
    return JSON.parse(execFileSync('gh', ['api', '--paginate', '--slurp', endpoint], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
}
function fetchAll(endpoint, key) { return gh(endpoint).flatMap(page => page[key] || []); }
function findRun(repository, sha) {
    const base = `repos/${repository}/actions`;
    const runs = fetchAll(`${base}/workflows/ci.yml/runs?event=push&branch=main&status=completed&head_sha=${sha}&per_page=100`, 'workflow_runs');
    for (const run of runs) {
        if (run.head_sha !== sha) continue;
        const jobs = { jobs: fetchAll(`${base}/runs/${run.id}/jobs?per_page=100`, 'jobs') };
        const artifacts = { artifacts: fetchAll(`${base}/runs/${run.id}/artifacts?per_page=100`, 'artifacts') };
        const result = resolveRun({ run, jobs, artifacts, sha, repository, now: Date.now() });
        if (result.reusable) return result;
    }
    return { reusable: false, reason: 'no eligible run' };
}
if (require.main === module) {
    try { console.log(JSON.stringify(findRun(process.argv[2], process.argv[3]))); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { resolveRun, matchesManifest, findRun, nodeMajorOf, REQUIRED_ARTIFACTS, REQUIRED_FIELDS };
