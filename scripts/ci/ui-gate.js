'use strict';
// Release 用。UI テストが成功したか、macOS runner が割り当てられず実行されなかった場合だけ通す。
const { applyCapacityTolerance, fetchRunJobs } = require('./gate');

async function main() {
    let needs = { 'ui-test': { result: process.env.UI_RESULT } };
    if (needs['ui-test'].result !== 'success') {
        // API が使えないときは許容せず失敗にする
        const tolerance = applyCapacityTolerance(needs, await fetchRunJobs().catch(() => null));
        needs = tolerance.needs;
        for (const note of tolerance.notes) console.log(`::warning::${note}`);
    }
    if (needs['ui-test'].result !== 'success') {
        console.error(`ui-test: ${process.env.UI_RESULT}`);
        process.exitCode = 1;
    }
}
main();
