'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const { initialize } = require('express-openapi');
const { isAdminApiPath, isMediaApiPath } = require('../../dist/model/auth/AuthGuard');
const route = require('../../dist/model/service/api/settings/system/dtcp-source');
const {
    default: ProtectedSourceSettings,
    SOURCE_PROFILE_SETTING_KEY,
} = require('../../dist/model/dlna/protected/ProtectedSourceSettings');
const { default: AppSettingApiModel, validateAppSettings } = require('../../dist/model/api/config/AppSettingApiModel');
const { default: ProtectedSourceBoundary } = require('../../dist/model/dlna/protected/ProtectedSourceBoundary');

const path = '/api/settings/system/dtcp-source';
const authRef = { profileRef: 'test-auth', mode: 'shared' };
const outputRef = { profileRef: 'test-output', mode: 'individual' };
const empty = { deviceAuthentication: null, protectedOutput: null };
const selection = { deviceAuthentication: authRef, protectedOutput: outputRef };
const sentinel = 'synthetic-field-must-not-escape';
const fixtureAuth = {
    isEnabled: () => true,
    verify: async value =>
        value === 'fixture-admin' ? { role: 'admin' } : value === 'fixture-user' ? { role: 'user' } : null,
};

async function harness(t, { auth = fixtureAuth, ready = true, initial, registry, writeFails = false } = {}) {
    let value = initial;
    const writes = [];
    const settings = () =>
        new ProtectedSourceSettings(
            {
                read: async () => value,
                write: async next => {
                    if (writeFails) throw new Error(sentinel);
                    writes.push(next);
                    value = next;
                },
            },
            registry,
        );
    const app = express();
    const deps = { auth: () => auth, visible: () => ready, settings };
    const get = route.sourceSettingOperation(deps, 'get');
    const put = route.sourceSettingOperation(deps, 'put');
    get.apiDoc = route.get.apiDoc;
    put.apiDoc = route.put.apiDoc;
    initialize({
        app,
        apiDoc: { openapi: '3.0.1', info: { title: 'Isolated Source Settings', version: '1' }, paths: {} },
        consumesMiddleware: { 'application/json': express.json({ limit: '8kb' }) },
        paths: [{ path, module: { get, put } }],
    });
    const listener = app.listen(0, '127.0.0.1');
    t.after(async () => {
        listener.closeAllConnections();
        await new Promise((resolve, reject) => listener.close(error => (error ? reject(error) : resolve())));
    });
    await once(listener, 'listening');
    async function call(method, body, cookie = 'fixture-admin') {
        const res = await fetch('http://127.0.0.1:' + listener.address().port + path, {
            method,
            headers: {
                'content-type': 'application/json',
                ...(cookie ? { cookie: 'epgstation_session=' + cookie } : {}),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { code: res.status, data: await res.json(), cache: res.headers.get('cache-control') };
    }
    return { call, writes };
}
const distinct = { list: async purpose => (purpose === 'device-authentication' ? [authRef] : [outputRef]) };

test('normal admin route is never an anonymous media URL; disabled app authentication is forbidden', async t => {
    assert.equal(isAdminApiPath(path.slice(4)), true);
    assert.equal(isMediaApiPath('GET', path.slice(4)), false);
    const h = await harness(t, {
        auth: { isEnabled: () => false, verify: async () => assert.fail('verify must not run') },
    });
    assert.equal((await h.call('GET')).code, 403);
    assert.equal((await h.call('PUT', empty)).code, 403);
    assert.deepEqual(h.writes, []);
});

test('no session, ordinary user and a disabled settings feature are rejected', async t => {
    const h = await harness(t, { ready: false });
    for (const method of ['GET', 'PUT']) {
        const body = method === 'PUT' ? empty : undefined;
        assert.equal((await h.call(method, body, '')).code, 401);
        assert.equal((await h.call(method, body, 'fixture-user')).code, 403);
        assert.equal((await h.call(method, body)).code, 404);
    }
    assert.deepEqual(h.writes, []);
});

test('no registered Source integration: no selectable refs, status disabled, unknown refs never persist', async t => {
    const h = await harness(t);
    const view = await h.call('GET');
    assert.equal(view.code, 200);
    assert.match(view.cache, /no-store/);
    assert.deepEqual(view.data, {
        enabled: false,
        sourceStatus: 'unavailable',
        selection: empty,
        options: { deviceAuthentication: [], protectedOutput: [] },
        hasUnavailableSelection: false,
    });
    assert.equal((await h.call('PUT', selection)).code, 400);
    assert.deepEqual(h.writes, []);
});

test('the named purposes keep different shared/individual references through HTTP save and re-open', async t => {
    const h = await harness(t, { registry: distinct });
    assert.equal((await h.call('PUT', selection)).code, 200);
    const response = await h.call('GET');
    assert.deepEqual(response.data.selection, selection);
    assert.equal(response.data.enabled, false);
    assert.deepEqual(h.writes, [selection]);
    const boundary = ProtectedSourceBoundary.fromGui(response.data.selection, {});
    assert.deepEqual(await boundary.listRecordings(), { status: 'disabled' });
    assert.deepEqual(await boundary.startRecording(1), { status: 'disabled' });
});

test('no secret/readable extensions leave the store, and stale refs can be cleared', async t => {
    const options = {
        ...authRef,
        get privateKey() {
            assert.fail('non-reference field read');
        },
    };
    const initial = { ...selection, protectedOutput: { profileRef: sentinel, mode: 'individual' }, secret: sentinel };
    const h = await harness(t, {
        initial,
        registry: {
            list: async purpose =>
                purpose === 'device-authentication' ? [options, options, { mode: 'bad', profileRef: sentinel }] : [],
        },
    });
    const view = (await h.call('GET')).data;
    assert.deepEqual(view.options, { deviceAuthentication: [authRef], protectedOutput: [] });
    assert.deepEqual(view.selection, { deviceAuthentication: authRef, protectedOutput: null });
    assert.equal(view.hasUnavailableSelection, true);
    assert.equal(JSON.stringify(view).includes(sentinel), false);
    assert.equal((await h.call('PUT', empty)).code, 200);
    assert.deepEqual(h.writes, [empty]);
    assert.equal((await h.call('GET')).data.hasUnavailableSelection, false);
});

test('same reference may appear for both purposes only with a matched mode in each purpose', async t => {
    const both = { deviceAuthentication: authRef, protectedOutput: authRef };
    const h = await harness(t, {
        registry: {
            list: async purpose =>
                purpose === 'device-authentication' ? [authRef] : [authRef, { ...authRef, mode: 'individual' }],
        },
    });
    assert.equal((await h.call('PUT', both)).code, 200);
    assert.equal((await h.call('PUT', { ...both, protectedOutput: { ...authRef, mode: 'individual' } })).code, 400);
    assert.deepEqual(h.writes, [both]);
});

test('punts attempted enable, purpose swap, raw credential fields, incomplete or bad payloads', async t => {
    const h = await harness(t, { registry: distinct });
    for (const body of [
        { enabled: true, ...selection },
        { deviceAuthentication: outputRef, protectedOutput: authRef },
        { ...selection, deviceAuthentication: { ...authRef, secret: sentinel } },
        { ...selection, deviceAuthentication: { ...authRef, profileRef: sentinel } },
        { ...selection, deviceAuthentication: { ...authRef, profileRef: 'https://example.invalid/credential' } },
        { ...selection, key: sentinel },
        { deviceAuthentication: null },
        { deviceAuthentication: '', protectedOutput: null },
    ]) {
        const response = await h.call('PUT', body);
        assert.equal(response.code, 400);
        assert.equal(JSON.stringify(response.data).includes(sentinel), false);
    }
    assert.deepEqual(h.writes, []);
});

test('write failure is sanitized; no operation or raw error is exposed', async t => {
    const h = await harness(t, { registry: distinct, writeFails: true });
    const response = await h.call('PUT', selection);
    assert.equal(response.code, 500);
    assert.deepEqual(response.data, { code: 500, message: 'SourceSettingsUnavailable' });
    assert.deepEqual(h.writes, []);
});

test('generic settings API cannot read, write or roll back the dedicated Source selection', async () => {
    const model = Object.create(AppSettingApiModel.prototype);
    model.ensureEnabled = () => {};
    model.db = {
        getAll: async () => ({
            series: { matchThreshold: 0.9 },
            [SOURCE_PROFILE_SETTING_KEY]: { enabled: true, secret: sentinel },
        }),
    };
    assert.deepEqual(await model.get(), { series: { matchThreshold: 0.9 } });
    assert.throws(() => validateAppSettings({ [SOURCE_PROFILE_SETTING_KEY]: selection }), /UnknownAppSetting/);
    await assert.rejects(model.rollback(SOURCE_PROFILE_SETTING_KEY), /UnknownAppSetting/);
});
