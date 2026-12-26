'use strict';
// PostgreSQL は表を作るだけで、共有は使えない (実 DB で確認していないため)
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const Http = require('../../dist/model/downloadShare/DownloadShareHttp').default;

test('PostgreSQL では共有が 404 で、保守処理も始めない', () => {
    const touched = [];
    const store = new Proxy({}, { get: (_, name) => () => (touched.push(name), Promise.resolve()) });
    const auth = { isEnabled: () => true };
    for (const [dbtype, disabled] of [['postgres', true], ['sqlite', false]]) {
        const config = { dbtype, auth: { enabled: true, allowAnonymous: false, downloadShare: { enabled: true } } };
        const router = new Http('/api', auth, { getConfig: () => config }, store, {}, () => {});
        assert.equal(router.enabled(), !disabled);
        if (!disabled) continue;
        let status = null;
        const res = {
            setHeader() {},
            removeHeader() {},
            set() { return this; },
            status(code) { status = code; return this; },
            end() {},
            json() {},
            send() {},
            sendStatus(code) { status = code; },
            writeHead(code) { status = code; return this; },
        };
        router.handle({ url: '/api/download/admin', method: 'GET', headers: {} }, res, () => assert.fail('passed through'));
        assert.equal(status, 404);
        router.startMaintenance();
        assert.equal(router.maintenanceTimer, null);
        assert.equal(router.loadTimer, null);
        assert.deepEqual(touched, []);
    }
});
