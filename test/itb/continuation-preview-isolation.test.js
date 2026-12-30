'use strict';
// 分割録画プレビューは、無効なら 404。CORS を付けず、後段のアクセスログにも URL を渡さない
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const cors = require('cors');
const Preview = require('../../dist/model/service/playback/ContinuationPreviewHttp').default;

test('プレビューの応答は CORS を持たず、アクセスログへ届かない', async t => {
    let authEnabled = false;
    const config = () => ({
        auth: { enabled: true },
        recording: {
            storageContinuationReadEnabled: true,
            storageContinuationPreviewEnabled: true,
            storageContinuationPreviewRouting: 'single-service',
        },
    });
    const logger = { getLogger: () => ({ system: {}, stream: {} }) };
    const preview = new Preview('/api/recording-preview', { isEnabled: () => authEnabled }, { config }, logger, {});
    const app = express();
    const reached = [];
    preview.mount(app);
    app.use((req, res) => {
        reached.push(req.originalUrl);
        res.status(200).end();
    });
    app.use(cors());
    const listener = app.listen(0, '127.0.0.1');
    await new Promise(resolve => listener.once('listening', resolve));
    t.after(() => listener.close());
    const call = (method, path) =>
        fetch(`http://127.0.0.1:${listener.address().port}${path}`, {
            method,
            headers: { origin: 'https://other.invalid' },
        });
    for (authEnabled of [false, true]) {
        for (const method of ['GET', 'POST', 'OPTIONS']) {
            for (const path of ['/api/recording-preview/x?token=secret', '/API/Recording-Preview/x']) {
                const res = await call(method, path);
                assert.ok(res.status >= 400, `${method} ${path} ${res.status}`);
                if (!authEnabled) assert.equal(res.status, 404);
                assert.equal(res.headers.get('access-control-allow-origin'), null);
            }
        }
    }
    assert.deepEqual(reached, []);
});
