'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('reflect-metadata');
const DlnaApiModel = require('../../dist/model/api/dlna/DlnaApiModel').default;
const { isAdminApiPath, isAnonymousApiRequestAllowed, isLoginRequiredApiPath, isMediaApiPath } = require('../../dist/model/auth/AuthGuard');

// ServiceServer と同じ判定: 管理者 API か、ログイン必須の API なら、匿名アクセスを通さない
const anonymousAllowed = (method, path) => isAnonymousApiRequestAllowed(method, true, isAdminApiPath(path) || isLoginRequiredApiPath(path));

test('DLNA 配信は匿名と media token を許可しない', () => {
    const path = '/dlna/devices/1/items/2/stream';
    assert.equal(anonymousAllowed('GET', path), false);
    assert.equal(anonymousAllowed('HEAD', path), false);
    assert.equal(isMediaApiPath('GET', path), false);
    assert.equal(isMediaApiPath('HEAD', path), false);
});

test('DLNA 配信リソースは Operator に照会する', async () => {
    const expected = { status: 'ok', url: 'http://10.0.0.1/a', isDtcp: false, mimeType: null, sizeBytes: null, location: 'http://10.0.0.1/device' };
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
    let status = 'notFound';
    let feedCalls = [];
    container.bind('IDlnaApiModel').toConstantValue({
        getPlaybackResource: async () => {
            if (status === 'throw') throw new Error('http://10.0.0.1/secret');
            if (status === 'dtcp') return { status, isDtcp: true, resourceIndex: 3, mimeType: 'video/mpeg', sizeBytes: 9 };
            return { status };
        },
    });
    container.bind('IDlnaDtcpFeed').toConstantValue({
        serve: async (req, res, target) => {
            feedCalls.push(target);
            res.statusCode = 200;
            res.end();
        },
    });
    try {
        for (const [value, expected] of [
            ['notFound', 404],
            ['conflict', 409],
            ['unavailable', 502],
            ['throw', 502],
            ['dtcp', 200],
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
                end() {
                    this.ended = true;
                },
            };
            await get({ params: { deviceId: '1', itemId: '2' }, query: { resource: 3 } }, res);
            assert.equal(res.statusCode, expected, value);
            assert.equal(res.headers['Cache-Control'], 'no-store');
            assert.doesNotMatch(JSON.stringify(res.body ?? {}), /10\.0\.0\.1|secret/);
            assert.notEqual(res.statusCode, 403, '保護の有無で 403 にしない');
        }
        assert.deepEqual(feedCalls, [{ deviceId: 1, itemId: 2, resourceIndex: 3, mimeType: 'video/mpeg', timeRange: null }]);
        // HEAD も同じ判定を通る
        status = 'conflict';
        const headRes = { headers: {}, setHeader() {}, status(code) { this.statusCode = code; return this; }, json() { return this; }, end() {} };
        await head({ params: { deviceId: '1', itemId: '2' }, query: { resource: 1 } }, headRes);
        assert.equal(headRes.statusCode, 409);
    } finally {
        container.unbind('IDlnaApiModel');
        container.unbind('IDlnaDtcpFeed');
    }
});

test('配信 API の時間指定は DTCP-IP だけに渡し、不正な値と非保護への指定は 400 にする', async () => {
    const container = require('../../dist/model/ModelContainer').default;
    const { get } = require('../../dist/model/service/api/dlna/devices/{deviceId}/items/{itemId}/stream');
    let kind = 'dtcp';
    const feedCalls = [];
    const proxyCalls = [];
    container.bind('IDlnaApiModel').toConstantValue({
        getPlaybackResource: async () =>
            kind === 'dtcp'
                ? { status: 'dtcp', isDtcp: true, resourceIndex: 3, mimeType: 'video/mpeg', sizeBytes: 9 }
                : { status: 'ok', url: 'http://10.0.0.1/a', location: 'http://10.0.0.1/d.xml' },
    });
    container.bind('IDlnaDtcpFeed').toConstantValue({
        serve: async (req, res, target) => {
            feedCalls.push(target.timeRange);
            res.statusCode = 200;
            res.end();
        },
    });
    container.bind('IDlnaPlaybackProxy').toConstantValue({
        stream: async (req, res) => {
            proxyCalls.push(true);
            res.statusCode = 200;
            res.end();
        },
    });
    const call = async query => {
        const res = {
            headers: {},
            setHeader() {},
            status(code) {
                this.statusCode = code;
                return this;
            },
            json() {
                return this;
            },
            end() {},
        };
        await get({ params: { deviceId: '1', itemId: '2' }, query: { resource: 3, ...query } }, res);
        return res.statusCode;
    };
    try {
        assert.equal(await call({ startMs: '60000', endMs: '120000' }), 200);
        assert.equal(await call({ startMs: '0' }), 200);
        assert.equal(await call({}), 200);
        // express-openapi は integer のクエリを数値へ型変換して渡す (実サーバの形)。文字列だけを想定すると、有効な指定が 400 になる
        assert.equal(await call({ startMs: 1200000 }), 200);
        assert.equal(await call({ startMs: 60000, endMs: 70000 }), 200);
        assert.deepEqual(feedCalls, [
            { startMs: 60000, endMs: 120000 },
            { startMs: 0, endMs: null },
            null,
            { startMs: 1200000, endMs: null },
            { startMs: 60000, endMs: 70000 },
        ]);
        // 形が不正、または終了が開始以前なら機器へ触れず 400
        const before = feedCalls.length;
        for (const query of [
            { startMs: '-1' },
            { startMs: '1.5' },
            { startMs: 'abc' },
            { endMs: '100' },
            { startMs: '100', endMs: '100' },
            { startMs: '100', endMs: '50' },
            { startMs: '1', endMs: 'x' },
            { startMs: '1234567890123456' },
            { startMs: -1 },
            { startMs: 1.5 },
            { startMs: 100, endMs: 100 },
            { startMs: 100, endMs: 50 },
            { startMs: Number.NaN },
            { startMs: Number.MAX_SAFE_INTEGER + 2 },
            { endMs: 100 },
        ]) {
            assert.equal(await call(query), 400, JSON.stringify(query));
        }
        assert.equal(feedCalls.length, before);
        // 非保護の中継は時間指定を扱えない。黙って全体を返さず 400
        kind = 'ok';
        assert.equal(await call({ startMs: '1000' }), 400);
        assert.deepEqual(proxyCalls, []);
        assert.equal(await call({}), 200);
        assert.deepEqual(proxyCalls, [true]);
    } finally {
        container.unbind('IDlnaApiModel');
        container.unbind('IDlnaDtcpFeed');
        container.unbind('IDlnaPlaybackProxy');
    }
});

test('再生可否 API は機器・録画の不在を 404、DLNA 無効を 409 にする', async () => {
    const container = require('../../dist/model/ModelContainer').default;
    const { get } = require('../../dist/model/service/api/dlna/devices/{deviceId}/items/{itemId}/playback');
    let next = null;
    container.bind('IDlnaApiModel').toConstantValue({
        getPlaybackAvailability: async () => {
            if (next instanceof Error) throw next;
            return { status: 'available', reason: null, resources: [] };
        },
    });
    try {
        const make = () => ({
            headers: {},
            header(name, val) {
                this.headers[name] = val;
                return this;
            },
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
        });
        for (const [error, expected] of [
            [null, 200],
            [new Error('DlnaDeviceNotFound'), 404],
            [new Error('DlnaItemNotFound'), 404],
            [new Error('DlnaDisabled'), 409],
            [new Error('boom'), 500],
        ]) {
            next = error;
            const res = make();
            await get({ params: { deviceId: '1', itemId: '2' } }, res);
            assert.equal(res.statusCode, expected, error ? error.message : 'ok');
        }
    } finally {
        container.unbind('IDlnaApiModel');
    }
});

test('再生可否 API と配信 (そのまま・サーバー圧縮の M2TS-LL / HLS) は管理者限定ではないが、匿名は通さず、保護の有無で扱いを変えない', () => {
    for (const path of [
        '/dlna/devices/1/items/2/playback',
        '/dlna/devices/1/items/2/stream',
        '/dlna/devices/1/items/2/m2tsll',
        '/dlna/devices/1/items/2/hls',
    ]) {
        assert.equal(isAdminApiPath(path), false, path);
        assert.equal(isLoginRequiredApiPath(path), true, path);
        assert.equal(anonymousAllowed('GET', path), false, path);
        assert.equal(isMediaApiPath('GET', path), false, path);
    }
});

test('再生可否 API は機器・録画が無ければ DlnaItemNotFound、null は同じ扱いにする', async () => {
    const dbWith = (device, item) => ({
        async findDeviceById() {
            return device;
        },
        async findItemById() {
            return item;
        },
    });
    const ipc = result => ({ dlna: { getPlaybackAvailability: async () => result } });
    const enabled = { getConfig: () => ({ dlna: { enabled: true } }) };
    const device = { id: 1 };
    const item = { id: 2, deviceId: 1, kind: 'item' };
    const ok = new DlnaApiModel(enabled, dbWith(device, item), ipc({ status: 'available', reason: null, resources: [] }));
    assert.deepEqual(await ok.getPlaybackAvailability(1, 2), { status: 'available', reason: null, resources: [] });
    const noDevice = new DlnaApiModel(enabled, dbWith(null, item), ipc(null));
    await assert.rejects(noDevice.getPlaybackAvailability(1, 2), { message: 'DlnaDeviceNotFound' });
    const noItem = new DlnaApiModel(enabled, dbWith(device, item), ipc(null));
    await assert.rejects(noItem.getPlaybackAvailability(1, 2), { message: 'DlnaItemNotFound' });
    const disabled = new DlnaApiModel({ getConfig: () => ({ dlna: { enabled: false } }) }, dbWith(device, item), ipc(null));
    await assert.rejects(disabled.getPlaybackAvailability(1, 2), { message: 'DlnaDisabled' });
});

