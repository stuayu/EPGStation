'use strict';
// サポートが終了した Node.js の major を package.json の engines.node から外す。
// 終了日は nodejs/Release の schedule.json を正とする。上限と CI で使う major は変えない。
const fs = require('node:fs');
const path = require('node:path');

const SCHEDULE_URL = 'https://raw.githubusercontent.com/nodejs/Release/main/schedule.json';
const RANGE = /^>=(\d+) <(\d+)$/;

/**
 * サポート中の LTS (偶数 major) だけが残るように下限を引き上げた範囲を返す。
 *
 * @param {string} range ">=24 <27" の形式
 * @param {Object} schedule nodejs/Release の schedule.json
 * @param {Date} now
 * @return {string}
 */
function supportedRange(range, schedule, now) {
    const matched = RANGE.exec(range);
    if (matched === null) {
        throw new Error(`unsupported engines.node format: ${range}`);
    }
    const upper = Number(matched[2]);
    let lower = Number(matched[1]);
    const today = now.toISOString().slice(0, 10);

    while (lower < upper) {
        const release = schedule[`v${lower}`];
        if (typeof release === 'undefined') {
            throw new Error(`schedule has no entry for v${lower}`);
        }
        // end の当日まではサポート中とみなす
        if (lower % 2 === 0 && release.end >= today) {
            return `>=${lower} <${upper}`;
        }
        lower++;
    }

    throw new Error(`no supported Node.js version left in ${range}; raise the upper bound first`);
}

async function main(root = path.resolve(__dirname, '..', '..')) {
    const response = await fetch(SCHEDULE_URL);
    if (!response.ok) {
        throw new Error(`failed to fetch schedule: ${response.status}`);
    }
    const schedule = await response.json();
    const read = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
    const pkg = read('package.json');
    const current = pkg.engines.node;
    const next = supportedRange(current, schedule, new Date());
    if (next === current) {
        console.log(`engines.node ${current}: all supported`);
        return;
    }

    const lock = read('package-lock.json');
    pkg.engines.node = next;
    lock.packages[''].engines.node = next;
    fs.writeFileSync(path.join(root, 'package.json'), `${JSON.stringify(pkg, null, 4)}\n`);
    fs.writeFileSync(path.join(root, 'package-lock.json'), `${JSON.stringify(lock, null, 4)}\n`);
    console.log(`engines.node ${current} -> ${next}`);
}

module.exports = { supportedRange };

if (require.main === module) {
    main().catch(err => {
        console.error(err);
        process.exitCode = 1;
    });
}
