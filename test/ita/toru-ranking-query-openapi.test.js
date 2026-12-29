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
 * GET /api/schedules/toru-ranking のクエリが、文字列のままではなく真偽値・数値でモデルへ渡ることを
 * dist の express-openapi 初期化とルートで確かめる。文字列のままだと絞り込みと同時放送の集約が黙って無効になる。
 */
test('GET /api/schedules/toru-ranking のクエリは型変換してモデルへ渡す', async () => {
    const received = [];
    if (container.isBound('IToruApiModel')) container.unbind('IToruApiModel');
    container.bind('IToruApiModel').toConstantValue({
        async ranking(query) {
            received.push({ ...query });
            return { total: 0, items: [] };
        },
    });

    const apiDoc = yaml.load(fs.readFileSync(path.join(__dirname, '../../api.yml'), 'utf8'));
    apiDoc.servers = [{ url: '/api' }];
    const app = express();
    // ServiceServer.initOpenApi と同じく、型変換の結果が残るように req.query を実体化する
    app.use((req, _res, next) => {
        Object.defineProperty(req, 'query', { value: req.query, writable: true, enumerable: true, configurable: true });
        next();
    });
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
            http.get({ host: '127.0.0.1', port, path: `/api/schedules/toru-ranking${query}` }, res => {
                let body = '';
                res.on('data', chunk => (body += chunk));
                res.on('end', () => resolve({ status: res.statusCode, body }));
            }).on('error', reject);
        });

    try {
        // 画面 (RankingQueryUtil.buildRankingQuery) が送る形
        const response = await get(
            '?startAt=1798543646084&endAt=1798556400000&sort=toruCount&includeOnAir=false&reservation=reserved,unreserved&groupBroadcasts=true&offset=0&limit=20&toruDisplayMode=national&isFree=true&genre=6&groupId=2&regionId=23',
        );
        assert.equal(response.status, 200, response.body);
        const query = received[0];
        assert.deepEqual(
            [query.groupBroadcasts, query.includeOnAir, query.isFree, query.genre, query.groupId, query.regionId],
            [true, false, true, 6, 2, 23],
        );
        assert.deepEqual([query.startAt, query.endAt], [1798543646084, 1798556400000]);
        assert.equal(query.reservation, 'reserved,unreserved');
    } finally {
        server.close();
        container.unbind('IToruApiModel');
    }
});
