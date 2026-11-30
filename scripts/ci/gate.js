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

if (require.main === module) {
    try {
        const needs = JSON.parse(process.env.NEEDS_JSON);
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
module.exports = { evaluateGate, expectedJobs };
