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
const { isAdminApiPath } = require('../../dist/model/auth/AuthGuard');

const layout = (type, hidden) => ({
    schemaVersion: 1,
    revision: 0,
    widgets: [{ id: `${type}-id`, type, x: 0, y: 0, w: 1, h: 1, ...(hidden === undefined ? {} : { hidden }), settings: {}, settingsSchemaVersion: 1 }],
});
const defaults = {
    schemaVersion: 1,
    revision: 1,
    layouts: { desktop: layout('section'), tablet: layout('section'), mobile: layout('section') },
    updatedAt: 10,
    updatedBy: 1,
};
const emptyPersonal = () => Object.fromEntries(['desktop', 'tablet', 'mobile'].map(device => [device, {
    mode: 'inherit', layout: null, baseDefaultRevision: null, updatedAt: 0, revision: 0,
}]));

const bind = (key, value) => {
    if (container.isBound(key)) container.unbind(key);
    container.bind(key).toConstantValue(value);
};

async function makeApiFixture() {
    const users = {
        admin: { id: 1, role: 'admin' },
        user: { id: 2, role: 'user' },
    };
    const auth = {
        isEnabled: () => true,
        isAnonymousAllowed: () => true,
        verify: async token => users[token] === undefined ? null : { uid: users[token].id, role: users[token].role },
        getStatus: async token => ({ enabled: true, initialized: true, user: users[token] ?? null }),
    };
    const personal = new Map();
    let conflict = false;
    let capturedWrite = null;
    const clientSettings = {
        getDashboardLayouts: async userId => userId === null ? emptyPersonal() : structuredClone(personal.get(userId) ?? emptyPersonal()),
        putDashboardLayout: async (userId, device, value, baseRevision) => {
            capturedWrite = { userId, device, value: structuredClone(value), baseRevision };
            if (conflict) {
                const current = structuredClone(personal.get(userId) ?? emptyPersonal());
                current[device] = { ...value, mode: 'custom', layout: layout('recording', false), revision: baseRevision + 1 };
                personal.set(userId, current);
                throw Object.assign(new Error('DashboardPersonalLayoutConflict'), { current: current[device], personal: current });
            }
            const current = structuredClone(personal.get(userId) ?? emptyPersonal());
            current[device] = { ...value, revision: baseRevision + 1, updatedAt: 20 };
            personal.set(userId, current);
            return current;
        },
    };
    const systemSettings = {
        getPublished: async () => structuredClone(defaults),
        getAdminState: async () => ({
            published: structuredClone(defaults),
            draft: { ...structuredClone(defaults), revision: 3, layouts: { desktop: layout('storage'), tablet: layout('storage'), mobile: layout('storage') } },
            history: [],
        }),
        saveDraft: async (_layouts, baseRevision, updatedBy) => ({ baseRevision, updatedBy }),
        publish: async (_baseRevision, updatedBy) => ({ updatedBy }),
        rollback: async (_historyId, _baseRevision, updatedBy) => ({ updatedBy }),
    };
    bind('IAuthModel', auth);
    bind('IClientSettingsApiModel', clientSettings);
    bind('IDashboardLayoutSettingsModel', systemSettings);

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
        errorMiddleware: (error, _req, res, _next) => res.status(400).json(error),
        errorTransformer: openApiError => ({ message: openApiError.message ?? 'OpenAPI validation error' }),
        exposeApiDocs: true,
        paths: path.join(__dirname, '../../dist/model/service/api'),
    });
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const port = server.address().port;
    const request = (method, url, body, token) => new Promise((resolve, reject) => {
        const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
        const req = http.request({
            host: '127.0.0.1', port, path: `/api${url}`, method,
            headers: {
                ...(payload === null ? {} : { 'content-type': 'application/json', 'content-length': payload.length }),
                ...(token === undefined ? {} : { cookie: `epgstation_session=${token}` }),
            },
        }, res => {
            let text = '';
            res.on('data', chunk => (text += chunk));
            res.on('end', () => {
                let data;
                try { data = text === '' ? null : JSON.parse(text); } catch { data = text; }
                resolve({ status: res.statusCode, data });
            });
        });
        req.on('error', reject);
        if (payload !== null) req.write(payload);
        req.end();
    });
    return {
        request,
        server,
        setConflict: value => { conflict = value; },
        getCapturedWrite: () => capturedWrite,
        cleanup: () => {
            server.close();
            for (const key of ['IAuthModel', 'IClientSettingsApiModel', 'IDashboardLayoutSettingsModel']) {
                if (container.isBound(key)) container.unbind(key);
            }
        },
    };
}

test('dashboard routes initialize from api.yml; drafts are private and invalidated sessions cannot write personal settings', async () => {
    assert.equal(isAdminApiPath('/dashboard/layouts/system'), true);
    assert.equal(isAdminApiPath('/dashboard/layouts/system/draft'), true);
    const fixture = await makeApiFixture();
    try {
        const publicView = await fixture.request('GET', '/dashboard/layouts');
        assert.equal(publicView.status, 200);
        assert.equal(Object.hasOwn(publicView.data, 'draft'), false);
        assert.equal(publicView.data.defaults.layouts.desktop.widgets[0].type, 'section');

        assert.equal((await fixture.request('GET', '/dashboard/layouts/system')).status, 401);
        assert.equal((await fixture.request('GET', '/dashboard/layouts/system', undefined, 'user')).status, 403);
        assert.equal((await fixture.request('PUT', '/dashboard/layouts/system/draft', { layouts: defaults.layouts, baseRevision: 0 }, 'user')).status, 403);
        const adminState = await fixture.request('GET', '/dashboard/layouts/system', undefined, 'admin');
        assert.equal(adminState.status, 200);
        assert.equal(adminState.data.draft.revision, 3);
        assert.equal(adminState.data.draft.layouts.desktop.widgets[0].type, 'storage');

        const change = { changes: { desktop: { mode: 'custom', layout: layout('section', true), baseRevision: 0 } } };
        const expired = await fixture.request('PUT', '/dashboard/layouts', change, 'expired-session');
        assert.equal(expired.status, 401);

        const accepted = await fixture.request('PUT', '/dashboard/layouts', change, 'user');
        assert.equal(accepted.status, 200);
        assert.equal(fixture.getCapturedWrite().userId, 2);
        assert.equal(fixture.getCapturedWrite().value.layout.widgets[0].hidden, true);
    } finally {
        fixture.cleanup();
    }
});

test('a genuine personal-layout 409 returns the server copy while retaining the request layout for client recovery', async () => {
    const fixture = await makeApiFixture();
    try {
        fixture.setConflict(true);
        const local = { changes: { desktop: { mode: 'custom', layout: layout('section', true), baseRevision: 0 } } };
        const result = await fixture.request('PUT', '/dashboard/layouts', local, 'user');
        assert.equal(result.status, 409);
        assert.equal(result.data.personal.desktop.layout.widgets[0].type, 'recording');
        assert.equal(result.data.personal.desktop.revision, 1);
        assert.equal(fixture.getCapturedWrite().value.layout.widgets[0].hidden, true);
    } finally {
        fixture.cleanup();
    }
});
