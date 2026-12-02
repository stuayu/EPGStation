'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');

test('再開 API: 更新後のジョブを返し、失敗は原因ごとの状態にして内部の詳細を出さない', async () => {
    const container = require('../../dist/model/ModelContainer').default;
    const { post } = require('../../dist/model/service/api/transfers/{id}/resume');
    const job = { id: 3, state: 'RECOVERY_REQUIRED' };
    let behavior = job;
    const received = [];
    container.bind('ITransferApiModel').toConstantValue({
        resume: async id => {
            received.push(id);
            if (behavior instanceof Error) throw behavior;
            return behavior;
        },
    });
    const call = async id => {
        const res = {
            headers: {},
            status(code) { this.statusCode = code; return this; },
            header(name, value) { this.headers[name] = value; },
            json(value) { this.body = value; return this; },
        };
        await post({ params: { id } }, res);
        return res;
    };
    try {
        const ok = await call('3');
        assert.equal(ok.statusCode, 200);
        assert.deepEqual(ok.body, job);
        assert.deepEqual(received, [3]);

        for (const [message, status] of [
            ['NOT_RESUMABLE', 409],
            ['RESUME_UNAVAILABLE', 409],
            ['DEVICE_BUSY', 409],
            ['SIDECAR_UNAVAILABLE', 503],
            ['TRANSFER_NOT_FOUND', 404],
        ]) {
            behavior = new Error(message);
            const res = await call('3');
            assert.equal(res.statusCode, status, message);
        }
        // 想定外の失敗は 500 で、内部の文言を返さない
        behavior = new Error('connect ECONNREFUSED /secret/path');
        const failed = await call('3');
        assert.equal(failed.statusCode, 500);
        assert.doesNotMatch(JSON.stringify(failed.body), /secret|ECONNREFUSED/);
        // 不正な id は 400 で、モデルを呼ばない
        const before = received.length;
        assert.equal((await call('abc')).statusCode, 400);
        assert.equal(received.length, before);
    } finally {
        container.unbind('ITransferApiModel');
    }
});
