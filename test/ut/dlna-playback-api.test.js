'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('reflect-metadata');
const DlnaApiModel = require('../../dist/model/api/dlna/DlnaApiModel').default;
const { isAdminApiPath, isAnonymousApiRequestAllowed, isMediaApiPath } = require('../../dist/model/auth/AuthGuard');

test('DLNA 配信は匿名と media token を許可しない', () => {
    const path = '/dlna/devices/1/items/2/stream';
    assert.equal(isAnonymousApiRequestAllowed('GET', true, isAdminApiPath(path)), false);
    assert.equal(isAnonymousApiRequestAllowed('HEAD', true, isAdminApiPath(path)), false);
    assert.equal(isMediaApiPath('GET', path), false);
    assert.equal(isMediaApiPath('HEAD', path), false);
});

test('DLNA 配信リソースは Operator に照会する', async () => {
    const expected = { status: 'protected' };
    const model = new DlnaApiModel(
        { getConfig: () => ({ dlna: { enabled: true } }) },
        {},
        {
            dlna: {
                getPlaybackResource: async (...args) => {
                    assert.deepEqual(args, [1, 2, 3]);
                    return expected;
                },
            },
        },
    );
    assert.equal(await model.getPlaybackResource(1, 2, 3), expected);
});

test('DLNA 配信エラーは URL を漏らさず状態に対応する', async () => {
    const container = require('../../dist/model/ModelContainer').default;
    const { get, head } = require('../../dist/model/service/api/dlna/devices/{deviceId}/items/{itemId}/stream');
    let status = 'protected';
    container.bind('IDlnaApiModel').toConstantValue({
        getPlaybackResource: async () => {
            if (status === 'throw') throw new Error('http://10.0.0.1/secret');
            return { status };
        },
    });
    try {
        for (const [value, expected] of [
            ['protected', 403],
            ['notFound', 404],
            ['conflict', 409],
            ['unavailable', 502],
            ['throw', 502],
        ]) {
            status = value;
            const res = {
                headers: {},
                setHeader(name, val) {
                    this.headers[name] = val;
                },
                status(code) {
                    this.statusCode = code;
                    return this;
                },
                json(body) {
                    this.body = body;
                    return this;
                },
            };
            await (value === 'protected' ? head : get)(
                { params: { deviceId: '1', itemId: '2' }, query: { resource: 1 } },
                res,
            );
            assert.equal(res.statusCode, expected);
            assert.equal(res.headers['Cache-Control'], 'no-store');
            assert.doesNotMatch(JSON.stringify(res.body), /10\.0\.0\.1|secret/);
            if (value === 'protected') assert.equal(res.body.code, 'PROTECTED');
        }
    } finally {
        container.unbind('IDlnaApiModel');
    }
});
