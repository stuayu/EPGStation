'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const openapi = require('express-openapi');
const yaml = require('js-yaml');
const { test } = require('node:test');
const container = require('../../dist/model/ModelContainer').default;

/**
 * GET /api/transfers の state クエリが、単一値でも 400 にならず、繰り返しの指定を配列として渡すことを
 * dist の express-openapi 初期化とルートで確かめる (実際の Express の query 解析・バリデーションを通す)。
 * 転送の本体 (DB・IPC) は使わず、呼び出された引数だけを記録するモデルを束縛する。
 */
test('GET /api/transfers の state は単一値・繰り返し・カンマ区切りを受け、一覧モデルへ同じ形で渡す', async () => {
    const received = [];
    if (container.isBound('ITransferApiModel')) container.unbind('ITransferApiModel');
    container.bind('ITransferApiModel').toConstantValue({
        async list(option) {
            received.push(option);
            return { total: 0, items: [] };
        },
    });

    const apiDoc = yaml.load(fs.readFileSync(path.join(__dirname, '../../api.yml'), 'utf8'));
    apiDoc.servers = [{ url: '/api' }];
    const app = express();
    await openapi.initialize({
        apiDoc,
        app,
        docsPath: '/docs',
        consumesMiddleware: {
            'application/json': express.json({ limit: '20mb' }),
            'text/text': express.text(),
            'multipart/form-data': (_req, _res, next) => next(),
        },
        errorMiddleware: (err, _req, res, _next) => res.status(400).json(err),
        errorTransformer: openApi => ({ message: openApi.message ?? 'OpenAPI validation error' }),
        exposeApiDocs: true,
        paths: path.join(__dirname, '../../dist/model/service/api'),
    });

    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const { port } = server.address();
    const get = query =>
        new Promise((resolve, reject) => {
            http.get({ host: '127.0.0.1', port, path: `/api/transfers${query}` }, res => {
                let body = '';
                res.on('data', chunk => (body += chunk));
                res.on('end', () => resolve({ status: res.statusCode, body }));
            }).on('error', reject);
        });

    try {
        const cases = [
            ['', undefined],
            ['?state=QUEUED', ['QUEUED']],
            ['?state=QUEUED&state=FAILED', ['QUEUED', 'FAILED']],
            ['?state=bogus', undefined],
        ];
        for (const [query, expected] of cases) {
            received.length = 0;
            const response = await get(query);
            assert.equal(response.status, 200, `${query || '(クエリなし)'} は 200 で返す: ${response.body}`);
            assert.equal(received.length, 1, `${query} で一覧モデルが 1 回呼ばれる`);
            assert.deepEqual(received[0].states, expected, `${query} の states`);
        }
    } finally {
        server.close();
        container.unbind('ITransferApiModel');
    }
});
