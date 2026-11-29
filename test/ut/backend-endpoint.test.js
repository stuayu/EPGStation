'use strict';

require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const { applyMirakurunEndpoint } = require('../../dist/model/MirakurunClientModel');

test('接続先の共通解釈は HTTP、Unix socket、named pipe の設定を保つ', () => {
    const cases = [
        ['https://example.test/root', undefined, { https: true, host: 'example.test', port: 443, basePath: '/root/api' }],
        ['http://example.test:40772/root', '/custom', { https: false, host: 'example.test', port: 40772, basePath: '/root/custom' }],
        ['http+unix://%2Ftmp%2Fmirakurun.sock/root', undefined, { socketPath: '/tmp/mirakurun.sock', basePath: '/root/api' }],
        ['http://unix:/tmp/mirakurun.sock:/root', '/custom', { socketPath: '/tmp/mirakurun.sock', basePath: '/root/custom' }],
        ['\\\\.\\pipe\\mirakurun', undefined, { socketPath: '\\\\.\\pipe\\mirakurun', basePath: '/api' }],
        ['\\\\.\\pipe\\mirakurun', '/custom', { socketPath: '\\\\.\\pipe\\mirakurun', basePath: '/custom' }],
    ];
    for (const [endpoint, apiPath, expected] of cases) {
        const client = { basePath: '/api' };
        applyMirakurunEndpoint(client, endpoint, apiPath);
        assert.deepEqual(client, expected, endpoint);
    }
});
