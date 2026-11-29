'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { createHash } = require('node:crypto');
const container = require('../../dist/model/ModelContainer').default;
const { get } = require('../../dist/model/service/api/channels/{channelId}/logo');
const { IChannelApiModelError } = require('../../dist/model/api/channel/IChannelApiModel');

async function request(logo, condition) {
    const original = container.get;
    container.get = () => ({
        getLogo: async () => {
            if (logo instanceof Error) throw logo;
            return logo;
        },
    });
    const res = {
        headers: {},
        setHeader(name, value) {
            this.headers[name.toLowerCase()] = value;
        },
        status(code) {
            this.code = code;
            return this;
        },
        end(body) {
            this.body = body;
        },
        json(body) {
            this.body = body;
        },
    };
    try {
        await get({ params: { channelId: '1' }, headers: { 'if-none-match': condition } }, res);
        return res;
    } finally {
        container.get = original;
    }
}

test('ロゴの内容に対応する ETag とキャッシュポリシーを返す', async () => {
    const data = Buffer.from('first');
    const res = await request(data);
    assert.equal(res.code, 200);
    assert.equal(res.headers.etag, `"${createHash('sha256').update(data).digest('hex')}"`);
    assert.equal(res.headers['cache-control'], 'private, max-age=3600, stale-while-revalidate=86400');
    assert.deepEqual(res.body, data);
    assert.notEqual((await request(Buffer.from('second'))).headers.etag, res.headers.etag);
});

test('複数候補、弱いタグ、ワイルドカードの一致時は本文なしの 304 を返す', async () => {
    const data = Buffer.from('first');
    const tag = `"${createHash('sha256').update(data).digest('hex')}"`;
    for (const condition of [tag, `"other", W/${tag}`, '*']) {
        const res = await request(data, condition);
        assert.equal(res.code, 304);
        assert.equal(res.body, undefined);
        assert.equal(res.headers.etag, tag);
    }
    assert.equal((await request(data, '"other"')).code, 200);
});

test('404 とその他のエラーは no-store で返す', async () => {
    for (const [error, code] of [
        [new Error(IChannelApiModelError.NOT_FOUND), 404],
        [new Error('oops'), 500],
    ]) {
        const res = await request(error);
        assert.equal(res.code, code);
        assert.equal(res.headers['cache-control'], 'no-store');
    }
});
