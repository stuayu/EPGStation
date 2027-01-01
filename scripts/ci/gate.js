'use strict';

function evaluateGate(needs, expected) {
    if (!needs || typeof needs !== 'object' || Array.isArray(needs) || !expected || typeof expected !== 'object' || Array.isArray(expected) || Object.keys(expected).length === 0) {
        return ['needs and expected must be non-empty expectation objects'];
    }
    const errors = [];
    for (const [name, requirement] of Object.entries(expected)) {
        const result = needs[name]?.result;
        if (requirement !== 'required' && requirement !== 'optional-skip') {
            errors.push(`${name}: invalid expectation ${requirement}`);
        } else if (result !== 'success' && !(requirement === 'optional-skip' && result === 'skipped')) {
            errors.push(`${name}: expected ${requirement}, got ${result ?? 'missing'}`);
        }
    }
    for (const name of Object.keys(needs)) {
        if (!Object.hasOwn(expected, name)) errors.push(`${name}: missing expectation`);
    }
    return errors;
}

// GitHub が runner を割り当てられず、ステップが 1 つも動かなかった macOS の job
const neverStarted = job =>
    job?.conclusion === 'cancelled' &&
    !job.runner_name &&
    Array.isArray(job.steps) &&
    job.steps.length === 0 &&
    Array.isArray(job.labels) &&
    job.labels.some(label => /^(macos|xcode)-/i.test(label));

// 未割り当ての workflow の結果は、GitHub の版により cancelled か abandoned になる
const isUnfinished = need => need?.result === 'cancelled' || need?.result === 'abandoned';

/**
 * GitHub の macOS runner が容量不足で割り当てられず、ステップが 1 つも動かないままキャンセルされた job は、
 * コードの検査結果ではない (job の annotation: "The job was not acquired by Runner of type hosted")。
 * 次をすべて満たす job だけを「検査できなかった」ものとして許し、gate には警告として残す。
 *   - 対象 workflow (needs の名前) の job で、conclusion が cancelled (needs の結果は cancelled または abandoned)
 *   - runner が割り当てられていない (runner_name が空) かつ steps が 0 件
 *   - ラベルが macOS の runner (macos-* / xcode-*)
 * 同じ workflow の ほかの job (matrix の別の脚) は success でなければならない。
 * 失敗した job や、実行が始まってから止まった job は許さない。
 */
function applyCapacityTolerance(needs, jobs) {
    const adjusted = { ...needs };
    const notes = [];
    if (!Array.isArray(jobs)) return { needs: adjusted, notes };
    for (const [name, need] of Object.entries(needs)) {
        if (!isUnfinished(need)) continue;
        const related = jobs.filter(job => typeof job?.name === 'string' && job.name.startsWith(`${name} /`));
        if (related.length === 0) continue;
        const tolerated = related.filter(neverStarted);
        const others = related.filter(job => !neverStarted(job));
        if (tolerated.length === 0 || !others.every(job => job.conclusion === 'success')) continue;
        adjusted[name] = { ...need, result: 'success' };
        notes.push(`${name}: runner 未割り当てでキャンセルされた job は検査できていない (${tolerated.map(job => job.name).join(', ')})`);
    }
    return { needs: adjusted, notes };
}

async function fetchRunJobs(env = process.env) {
    const { GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: runId, GH_TOKEN: token } = env;
    if (!repo || !runId || !token) return null;
    const jobs = [];
    for (let page = 1; page <= 5; page++) {
        const response = await fetch(`https://api.github.com/repos/${repo}/actions/runs/${runId}/jobs?per_page=100&filter=latest&page=${page}`, {
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
        });
        if (!response.ok) return null;
        const body = await response.json();
        jobs.push(...(body.jobs ?? []));
        if ((body.jobs ?? []).length < 100) break;
    }
    return jobs;
}

/**
 * ci.yml の各 job の if と同じ条件で、必須か省略可かを決める。
 * 重複の省略は作業ブランチの push だけに認める (PR と main では duplicate を信用しない)。
 */
function expectedJobs(outputs = {}, { eventName, ref }) {
    const pr = eventName === 'pull_request';
    const branchPush = eventName === 'push' && ref !== 'refs/heads/main';
    const active = !(branchPush && outputs.duplicate === 'true');
    const full = outputs.full === 'true' || (eventName === 'push' && ref === 'refs/heads/main');
    const required = value => (active && value ? 'required' : 'optional-skip');
    const onPr = target => full || (pr && outputs[target] === 'true');
    return {
        changes: 'required',
        governance: 'required',
        'ui-test': required(pr || full || outputs.web === 'true'),
        test: required(true),
        web: required(pr || full || ['web', 'android', 'ios'].some(target => outputs[target] === 'true')),
        build: required(pr || full),
        android: required(onPr('android')),
        ios: required(onPr('ios')),
        sidecar: required(onPr('sidecar')),
        docker: required(onPr('docker')),
    };
}

async function main() {
    try {
        let needs = JSON.parse(process.env.NEEDS_JSON);
        if (Object.values(needs).some(isUnfinished)) {
            // API が使えないときは許容せず、従来どおり失敗にする
            const tolerance = applyCapacityTolerance(needs, await fetchRunJobs().catch(() => null));
            needs = tolerance.needs;
            for (const note of tolerance.notes) console.log(`::warning::${note}`);
        }
        const expected = expectedJobs(needs.changes?.outputs, { eventName: process.env.EVENT_NAME, ref: process.env.GITHUB_REF });
        const errors = evaluateGate(needs, expected);
        if (errors.length) {
            console.error(errors.join('\n'));
            process.exitCode = 1;
        } else console.log('CI gate passed');
    } catch (error) {
        console.error(`CI gate input error: ${error.message}`);
        process.exitCode = 1;
    }
}
if (require.main === module) main();
module.exports = { evaluateGate, expectedJobs, applyCapacityTolerance, neverStarted, fetchRunJobs };
