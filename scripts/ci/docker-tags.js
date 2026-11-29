'use strict';

// release-version.js is shared with the Release workflow. Its classify contract is
// { valid, prerelease }; compare returns a signed number.
function tags(version, existing, versions) {
    if (version !== 'main' && !/^[\w][\w.-]{0,127}$/.test(version)) throw new Error('Invalid Docker tag');
    const result = { debian: [`${version}-debian`, version], alpine: [`${version}-alpine`] };
    if (version === 'main') return result;
    const kind = versions.classify(version);
    if (!kind.valid) throw new Error(`Invalid release version: ${version}`);
    if (!Array.isArray(existing) || !existing.every(v => typeof v === 'string')) throw new Error('Invalid existing tags');
    if (!kind.prerelease && !existing.some(v => {
        const candidate = versions.classify(v);
        return candidate.valid && !candidate.prerelease && versions.compare(v, version) > 0;
    })) {
        result.debian.push('debian', 'latest');
        result.alpine.push('alpine');
    }
    return result;
}
module.exports = { tags };

if (require.main === module) {
    const fs = require('node:fs');
    const version = process.argv[2];
    const existing = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
    const versions = version === 'main' ? {} : require('./release-version');
    process.stdout.write(JSON.stringify(tags(version, existing, versions)));
}
