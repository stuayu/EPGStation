'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');

test('機器の手動登録 API: 結果を 201 / 200 で返し、失敗は原因ごとの状態にして機器 URL を返さない', async () => {
    const container = require('../../dist/model/ModelContainer').default;
    const { post } = require('../../dist/model/service/api/dlna/devices/index');
    const device = { id: 4, udn: 'uuid:x', friendlyName: 'x', location: 'http://192.168.0.20/d.xml', capabilities: {}, online: true };
    let behavior = { created: true };
    const received = [];
    container.bind('IDlnaApiModel').toConstantValue({
        registerDevice: async location => {
            received.push(location);
            if (behavior instanceof Error) throw behavior;
            return { device, created: behavior.created };
        },
    });
    const call = async body => {
        const res = {
            headers: {},
            status(code) { this.statusCode = code; return this; },
            header(name, value) { this.headers[name] = value; },
            json(value) { this.body = value; return this; },
        };
        await post({ body }, res);
        return res;
    };
    try {
        const created = await call({ location: 'http://192.168.0.20/d.xml' });
        assert.equal(created.statusCode, 201);
        assert.equal(created.body.created, true);
        assert.equal(created.body.device.id, 4);
        behavior = { created: false };
        assert.equal((await call({ location: 'http://192.168.0.20/d.xml' })).statusCode, 200);
        assert.deepEqual(received, ['http://192.168.0.20/d.xml', 'http://192.168.0.20/d.xml']);

        // 形が不正な body は機器へ触れず 400
        const before = received.length;
        for (const body of [undefined, null, {}, { location: 1 }, { location: null }, { location: ['x'] }]) {
            assert.equal((await call(body)).statusCode, 400, JSON.stringify(body));
        }
        assert.equal(received.length, before);

        for (const [message, status] of [
            ['DlnaDisabled', 409],
            ['DLNA_DISABLED', 409],
            ['INVALID_LOCATION', 400],
            ['LOCATION_NOT_ALLOWED', 400],
            ['DEVICE_UNREACHABLE', 502],
            ['INVALID_UDN', 502],
            ['SIDECAR_UNAVAILABLE', 503],
        ]) {
            behavior = new Error(message);
            const res = await call({ location: 'http://192.168.0.20/d.xml' });
            assert.equal(res.statusCode, status, message);
            assert.doesNotMatch(JSON.stringify(res.body), /192\.168/);
        }
        // 想定外の失敗は 500。内容は errors に入るが、機器 URL は呼び出し側が文言へ入れない前提
        behavior = new Error('SOMETHING_ELSE');
        assert.equal((await call({ location: 'http://192.168.0.20/d.xml' })).statusCode, 500);
    } finally {
        container.unbind('IDlnaApiModel');
    }
});
