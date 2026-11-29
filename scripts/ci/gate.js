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

if (require.main === module) {
    try {
        const errors = evaluateGate(JSON.parse(process.env.NEEDS_JSON), JSON.parse(process.env.EXPECTED_JSON));
        if (errors.length) {
            console.error(errors.join('\n'));
            process.exitCode = 1;
        } else console.log('CI gate passed');
    } catch (error) {
        console.error(`CI gate input error: ${error.message}`);
        process.exitCode = 1;
    }
}
module.exports = { evaluateGate };
