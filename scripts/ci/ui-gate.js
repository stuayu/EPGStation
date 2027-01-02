'use strict';
// Release 用。対象の job (既定は ui-test) が成功したか、macOS runner が割り当てられず実行されなかった場合だけ通す。
// NEED_NAME=build のときは、macOS の脚を欠いたことを macos_missing として後続の job へ伝える。
const fs = require('node:fs');
const { applyCapacityTolerance, fetchRunJobs } = require('./gate');

async function main() {
    const name = process.env.NEED_NAME || 'ui-test';
    const result = process.env.NEED_RESULT || process.env.UI_RESULT;
    let needs = { [name]: { result } };
    let tolerated = false;
    if (result !== 'success') {
        // API が使えないときは許容せず失敗にする
        const tolerance = applyCapacityTolerance(needs, await fetchRunJobs().catch(() => null));
        needs = tolerance.needs;
        tolerated = needs[name].result === 'success';
        for (const note of tolerance.notes) console.log(`::warning::${note}`);
    }
    if (needs[name].result !== 'success') {
        console.error(`${name}: ${result}`);
        process.exitCode = 1;
        return;
    }
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `macos_missing=${name === 'build' && tolerated}\n`);
}
main();
