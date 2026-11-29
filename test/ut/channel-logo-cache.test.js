'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const ChannelApiModel = require('../../dist/model/api/channel/ChannelApiModel').default;

function setup(fetch) {
    const channel = { hasLogoData: true };
    let checks = 0;
    const model = new ChannelApiModel(
        {
            findId: async () => {
                checks++;
                return channel;
            },
        },
        { getClient: () => ({ getLogoImage: fetch }) },
        {},
        {},
    );
    return { model, channel, checks: () => checks };
}

test('同時 20 要求を 1 回にまとめ、毎回 DB を確認する', async () => {
    let calls = 0;
    let resolve;
    const { model, checks } = setup(() => {
        calls++;
        return new Promise(r => {
            resolve = r;
        });
    });
    const requests = Array.from({ length: 20 }, () => model.getLogo(1));
    await new Promise(r => setImmediate(r));
    assert.equal(calls, 1);
    resolve(Buffer.from('logo'));
    assert.equal((await Promise.all(requests)).length, 20);
    assert.equal(checks(), 20);
});

test('成功は 6 時間保持し、hasLogoData を優先する', async () => {
    let now = 1000;
    let calls = 0;
    const original = Date.now;
    Date.now = () => now;
    try {
        const { model, channel } = setup(async () => Buffer.from(String(++calls)));
        assert.equal(String(await model.getLogo(1)), '1');
        now += 6 * 3600 * 1000 - 1;
        assert.equal(String(await model.getLogo(1)), '1');
        channel.hasLogoData = false;
        await assert.rejects(model.getLogo(1), { message: 'notfound' });
        channel.hasLogoData = true;
        now++;
        assert.equal(String(await model.getLogo(1)), '2');
    } finally {
        Date.now = original;
    }
});

test('404 は 60 秒保持し、その他の失敗は同時要求に共有して次回再試行する', async () => {
    let now = 1000;
    let calls = 0;
    const original = Date.now;
    Date.now = () => now;
    try {
        const error = new Error('failure');
        const { model } = setup(async id => {
            calls++;
            if (id === 1) throw { status: 404 };
            throw error;
        });
        await assert.rejects(model.getLogo(1), { message: 'notfound' });
        await assert.rejects(model.getLogo(1), { message: 'notfound' });
        assert.equal(calls, 1);
        now += 60000;
        await assert.rejects(model.getLogo(1), { message: 'notfound' });
        assert.equal(calls, 2);
        const results = await Promise.allSettled(Array.from({ length: 20 }, () => model.getLogo(2)));
        assert.ok(results.every(result => result.status === 'rejected' && result.reason === error));
        assert.equal(calls, 3);
        await assert.rejects(model.getLogo(2), error);
        assert.equal(calls, 4);
    } finally {
        Date.now = original;
    }
});

test('300 局の LRU で直近に参照した局は残す', async () => {
    let calls = 0;
    const { model } = setup(async id => {
        calls++;
        return Buffer.from(String(id));
    });
    for (let id = 1; id <= 300; id++) await model.getLogo(id);
    await model.getLogo(1);
    await model.getLogo(301);
    await model.getLogo(1);
    assert.equal(calls, 301);
    await model.getLogo(2);
    assert.equal(calls, 302);
});
