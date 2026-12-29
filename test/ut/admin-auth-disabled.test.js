'use strict';

require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const { decideHeavyAnalysisBenchmarkAccess } = require('../../dist/model/service/api/recorded/HeavyAnalysisBenchmarkRouteUtil');
const {
    decideDtcpSourceAdminAccess,
    sourceSettingOperation,
} = require('../../dist/model/service/api/settings/system/dtcp-source');
const { decideDashboardAdminAccess } = require('../../dist/model/service/api/dashboard/DashboardLayoutRouteUtil');
const {
    decideDownloadShareAdminActor,
    isDownloadShareEnabled,
} = require('../../dist/model/downloadShare/DownloadShareHttp');
const DownloadShareStore = require('../../dist/model/downloadShare/DownloadShareStore').default;
const dashboardSettingsUtil = require('../../dist/model/api/dashboard/DashboardLayoutSettingsUtil');

test('Whisper / OCR の管理者判定は認証無効なら許可し、有効時は 401 / 403 を維持する', () => {
    assert.equal(decideHeavyAnalysisBenchmarkAccess(false, null), null);
    assert.deepEqual(decideHeavyAnalysisBenchmarkAccess(true, null), { code: 401, message: 'Unauthorized' });
    assert.deepEqual(decideHeavyAnalysisBenchmarkAccess(true, { role: 'user' }), { code: 403, message: 'Forbidden' });
    assert.equal(decideHeavyAnalysisBenchmarkAccess(true, { role: 'admin' }), null);
});

test('DTCP source の管理者判定は認証無効なら許可し、有効時は 401 / 403 を維持する', () => {
    assert.equal(decideDtcpSourceAdminAccess(false, null), null);
    assert.deepEqual(decideDtcpSourceAdminAccess(true, null), { code: 401, message: 'Unauthorized' });
    assert.deepEqual(decideDtcpSourceAdminAccess(true, { role: 'user' }), { code: 403, message: 'Forbidden' });
    assert.equal(decideDtcpSourceAdminAccess(true, { role: 'admin' }), null);
});

test('DTCP source API は認証無効時に通り、systemSettings の機能トグルは維持する', async () => {
    const calls = { verified: 0, get: 0 };
    const makeResponse = () => ({
        statusCode: 200,
        headers: {},
        body: undefined,
        setHeader(name, value) { this.headers[name] = value; },
        status(code) { this.statusCode = code; return this; },
        header(name, value) { this.headers[name] = value; return this; },
        json(body) { this.body = body; return this; },
    });
    const run = async (authEnabled, visible) => {
        const operation = sourceSettingOperation({
            auth: () => ({
                isEnabled: () => authEnabled,
                verify: async () => { calls.verified++; return null; },
            }),
            visible: () => visible,
            settings: () => ({ get: async () => { calls.get++; return { selected: 'safe-id' }; } }),
        }, 'get');
        const response = makeResponse();
        await operation({ headers: {}, body: undefined }, response);
        return response;
    };

    const disabledAuth = await run(false, true);
    assert.equal(disabledAuth.statusCode, 200);
    assert.deepEqual(disabledAuth.body, { selected: 'safe-id' });
    assert.equal(calls.verified, 0);
    assert.equal(calls.get, 1);

    const disabledFeature = await run(false, false);
    assert.equal(disabledFeature.statusCode, 404);
    assert.equal(calls.get, 1);
    const enabledNoSession = await run(true, true);
    assert.equal(enabledNoSession.statusCode, 401);
});

test('システム標準レイアウトは認証無効時に null の更新者で許可し、有効時の判定を維持する', () => {
    assert.deepEqual(decideDashboardAdminAccess(false, null), { allowed: true, adminId: null });
    assert.deepEqual(decideDashboardAdminAccess(true, null), {
        allowed: false,
        code: 401,
        message: 'DashboardLayoutAdminRequired',
    });
    assert.deepEqual(decideDashboardAdminAccess(true, { id: 12, role: 'user' }), {
        allowed: false,
        code: 403,
        message: 'DashboardLayoutAdminRequired',
    });
    assert.deepEqual(decideDashboardAdminAccess(true, { id: 13, role: 'admin' }), { allowed: true, adminId: 13 });
});

test('システム標準レイアウトはユーザー ID なしの更新者を保存できる', () => {
    const layout = {
        schemaVersion: 1,
        revision: 0,
        widgets: [{ id: 'section', type: 'section', x: 0, y: 0, w: 1, h: 1, settings: {}, settingsSchemaVersion: 1 }],
    };
    const stateValue = { schemaVersion: 1, revision: 0, layouts: { desktop: layout, tablet: layout, mobile: layout }, updatedAt: 0, updatedBy: null };
    const next = dashboardSettingsUtil.saveDashboardDefaultsDraft(
        { published: structuredClone(stateValue), draft: structuredClone(stateValue), history: [] },
        stateValue.layouts,
        0,
        1,
        null,
    );
    assert.equal(next.draft.updatedBy, null);
});

test('録画共有は認証無効時も機能トグルで制御し、認証有効時の条件を維持する', () => {
    const enabledConfig = { allowAnonymous: false, downloadShare: { enabled: true } };
    assert.equal(isDownloadShareEnabled(false, enabledConfig), true);
    assert.equal(isDownloadShareEnabled(false, { downloadShare: { enabled: true } }), true);
    assert.equal(isDownloadShareEnabled(false, { downloadShare: { enabled: false } }), false);
    assert.equal(isDownloadShareEnabled(true, enabledConfig), true);
    assert.equal(isDownloadShareEnabled(true, { downloadShare: { enabled: true } }), false);

    assert.deepEqual(decideDownloadShareAdminActor(false, null), { uid: 0, role: 'admin' });
    assert.equal(decideDownloadShareAdminActor(true, null), null);
    assert.deepEqual(decideDownloadShareAdminActor(true, { uid: 15, role: 'admin' }), { uid: 15, role: 'admin' });
    assert.deepEqual(decideDownloadShareAdminActor(true, { uid: 16, role: 'user' }), { uid: 16, role: 'user' });
});

test('録画共有は DB の必須作成者欄に system actor 0 を保存できる', async () => {
    const created = [];
    const store = new DownloadShareStore({ create: async input => created.push(input) });
    const limits = {
        expiresAt: 60001,
        ipWindowMs: 86400000,
        maxUniqueIps: 1,
        requestWindowMs: 60000,
        maxRequests: 1,
        maxDownloadStarts: 1,
        maxConcurrent: 1,
        maxBytes: 10,
        maxMbps: 0,
    };
    await store.issue({ videoFileId: 1, recordedId: 2, createdBy: 0, fileFingerprint: 'a'.repeat(64), limits }, 1);
    assert.equal(created[0].createdBy, 0);
});
