'use strict';
// better-sqlite3 が読み込めない環境 (MariaDB 利用でのビルド不備など) でも、
// 起動・再生・エンコード・削除が main と同じに動くことを確認する。
require('reflect-metadata');
const Module = require('node:module');
const load = Module._load;
Module._load = function (request, ...rest) {
    if (request === 'better-sqlite3') throw new Error('Cannot load better-sqlite3 (test)');
    return load.call(this, request, ...rest);
};
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-no-sqlite-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const logger = { getLogger: () => ({ system: { info() {}, warn() {}, error() {} }, encode: { info() {}, warn() {}, error() {} } }) };

test('Operator ロックを作れないだけでは起動を止めない', async () => {
    const { acquireOperatorLockOrContinue } = require('../../dist/model/operator/storage/OperatorLock');
    const warnings = [];
    await acquireOperatorLockOrContinue(path.join(dir, 'operator-lock.db'), message => warnings.push(message));
    assert.equal(warnings.length, 1);
});

test('エンコードキューは代替ファイルに保存して実行を続ける', async () => {
    const Store = require('../../dist/model/service/encode/EncodeQueueStoreModel').default;
    const Manage = require('../../dist/model/service/encode/EncodeManageModel').default;
    const open = () => {
        const store = new Store(logger);
        store.filePath = path.join(dir, 'encodeQueue.json');
        return new Manage(
            logger,
            { getConfig: () => ({ concurrentEncodeNum: 1 }) },
            { getExecution: async () => 'x', unLockExecution() {} },
            async () => ({ option: null, setOption(v) { this.option = v; }, getEncodeOption() { return this.option; }, getProgressInfo: () => null }),
            { emitAddEncode() {} },
            store,
        );
    };
    const first = open();
    first.emitNeedsCheckQueue = () => {};
    await first.restore();
    assert.equal(first.isQueueHeld(), false);
    await first.push({ recordedId: 1, sourceVideoFileId: 2, parentDir: 'A', mode: 'qa', removeOriginal: false });
    const second = open();
    second.emitNeedsCheckQueue = () => {};
    await second.restore();
    assert.deepEqual(second.getEncodeInfo().waitQueue.map(x => x.recordedId), [1]);
});
