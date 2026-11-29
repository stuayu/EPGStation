'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const ClientSettingsApiModel = require('../../dist/model/api/clientSettings/ClientSettingsApiModel').default;
const DashboardLayoutSettingsModel = require('../../dist/model/api/dashboard/DashboardLayoutSettingsModel').default;
const { validateAppSettingValue } = require('../../dist/model/api/config/AppSettingSchema');

const makeLayouts = () => Object.fromEntries(['desktop', 'tablet', 'mobile'].map(device => [device, {
    schemaVersion: 1, revision: 0,
    widgets: [{ id: `${device}-section`, type: 'section', x: 0, y: 0, w: 1, h: 1, settings: {}, settingsSchemaVersion: 1 }],
}]));
const custom = device => ({
    mode: 'custom', layout: { schemaVersion: 1, revision: 1, widgets: [{ id: `${device}-custom`, type: 'storage', x: 0, y: 0, w: 1, h: 1, hidden: true, settings: {}, settingsSchemaVersion: 1 }] },
    baseDefaultRevision: 0, updatedAt: 0, revision: 0,
});

function makeSettingsModel() {
    const rows = new Map();
    const repository = {
        findOneBy: async ({ userId }) => rows.get(userId) ?? null,
        create: value => ({ ...value, settings: value.settings ?? '{}', updatedAt: value.updatedAt ?? 0 }),
        save: async entity => { rows.set(entity.userId, { ...entity }); return entity; },
        insert: async entity => {
            if (rows.has(entity.userId)) throw Object.assign(new Error('duplicate userId'), { code: 'ER_DUP_ENTRY' });
            rows.set(entity.userId, { ...entity });
            return { identifiers: [{ userId: entity.userId }] };
        },
        update: async (criteria, values) => {
            const current = rows.get(criteria.userId);
            if (current === undefined || current.updatedAt !== criteria.updatedAt) return { affected: 0 };
            rows.set(criteria.userId, { ...current, ...values });
            return { affected: 1 };
        },
    };
    const manager = { getRepository: () => repository };
    const connection = { options: { type: 'better-sqlite3' }, getRepository: () => repository, transaction: callback => callback(manager) };
    const model = new ClientSettingsApiModel({ getConnection: async () => connection });
    return { model, rows, repository };
}

test('個人レイアウトは認証ユーザーごとに分離される', async () => {
    const { model, rows } = makeSettingsModel();
    let userOne = await model.getDashboardLayouts(11);
    userOne.desktop = custom('desktop');
    await model.putDashboardLayout(11, 'desktop', userOne.desktop, 0);
    assert.equal((await model.getDashboardLayouts(11)).desktop.mode, 'custom');
    assert.equal((await model.getDashboardLayouts(11)).desktop.layout.widgets[0].hidden, true);
    assert.equal((await model.getDashboardLayouts(12)).desktop.mode, 'inherit');
    const syncState = await model.get(11);
    await model.put(11, { settings: { themeColor: 'blue' } }, syncState.updatedAt);
    assert.equal((await model.getDashboardLayouts(11)).desktop.mode, 'custom');
    await assert.rejects(model.put(11, { dashboardLayouts: {} }, syncState.updatedAt), /InvalidClientSettings/);
    assert.equal(rows.size, 1);
});

test('認証無効モードは匿名共有行を読まず、個人設定のサーバー保存を拒否する', async () => {
    const { model, rows } = makeSettingsModel();
    const anonymous = await model.getDashboardLayouts(null);
    assert.equal(anonymous.desktop.mode, 'inherit');
    await assert.rejects(model.putDashboardLayout(null, 'desktop', custom('desktop'), 0), /AnonymousLocalOnly/);
    assert.equal(rows.has(0), false);
});

test('同じ端末の同時更新は一方を409相当の競合にし、別端末の更新は両方残す', async () => {
    const { model } = makeSettingsModel();
    const sameDevice = await Promise.allSettled([
        model.putDashboardLayout(20, 'desktop', custom('desktop'), 0),
        model.putDashboardLayout(20, 'desktop', custom('desktop'), 0),
    ]);
    assert.equal(sameDevice.filter(item => item.status === 'fulfilled').length, 1);
    const rejected = sameDevice.find(item => item.status === 'rejected');
    assert.match(rejected.reason.message, /DashboardPersonalLayoutConflict/);
    const differentDevice = await Promise.all([
        model.putDashboardLayout(21, 'desktop', custom('desktop'), 0),
        model.putDashboardLayout(21, 'mobile', custom('mobile'), 0),
    ]);
    assert.equal(differentDevice[0].desktop.revision, 1);
    assert.equal(differentDevice[1].mobile.revision, 1);
});

test('別プロセスの同じ revision 更新は ClientSetting.updatedAt CAS で直列化される', async () => {
    const first = makeSettingsModel();
    const second = new ClientSettingsApiModel({ getConnection: async () => {
        const repository = first.repository;
        return {
            options: { type: 'better-sqlite3' },
            getRepository: () => repository,
            transaction: callback => callback({ getRepository: () => repository }),
        };
    } });
    const results = await Promise.allSettled([
        first.model.putDashboardLayout(31, 'desktop', custom('desktop'), 0),
        second.putDashboardLayout(31, 'desktop', custom('desktop'), 0),
    ]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.match(results.find(result => result.status === 'rejected').reason.message, /DashboardPersonalLayoutConflict/);
});

test('AppSetting経由のシステム標準は検証され、下書き・公開・履歴・復元が永続化される', async () => {
    const state = { published: { schemaVersion: 1, revision: 0, layouts: makeLayouts(), updatedAt: 0, updatedBy: null }, draft: { schemaVersion: 1, revision: 0, layouts: makeLayouts(), updatedAt: 0, updatedBy: null }, history: [] };
    assert.doesNotThrow(() => validateAppSettingValue('dashboard', { systemLayouts: state }));
    assert.throws(() => validateAppSettingValue('dashboard', { systemLayouts: { ...state, published: { ...state.published, layouts: { desktop: {}, tablet: {}, mobile: {} } } } }), /AppSettingInvalid:dashboard/);

    const settings = new Map([['dashboard', { other: true }]]);
    let settingsUpdatedAt = 10;
    const db = {
        getAll: async () => Object.fromEntries(settings),
        getEntry: async key => settings.has(key) ? { value: settings.get(key), updatedAt: settingsUpdatedAt } : null,
        compareAndSwap: async (key, expectedUpdatedAt, value) => {
            if (expectedUpdatedAt === null ? settings.has(key) : !settings.has(key) || expectedUpdatedAt !== settingsUpdatedAt) return false;
            settings.set(key, value);
            settingsUpdatedAt += 1;
            return true;
        },
        upsert: async values => { for (const [key, value] of Object.entries(values)) settings.set(key, value); },
    };
    const model = new DashboardLayoutSettingsModel(db);
    const draftLayouts = makeLayouts();
    draftLayouts.desktop.widgets[0].type = 'storage';
    draftLayouts.desktop.widgets[0].hidden = true;
    const draft = await model.saveDraft(draftLayouts, 0, 4);
    assert.equal(draft.published.layouts.desktop.widgets[0].type, 'continueWatching');
    assert.equal(draft.draft.layouts.desktop.widgets[0].type, 'storage');
    assert.equal(draft.draft.layouts.desktop.widgets[0].hidden, true);
    assert.equal(settings.get('dashboard').other, true);
    await assert.rejects(model.saveDraft(makeLayouts(), 0, 5), /DashboardDefaultsConflict/);
    const published = await model.publish(draft.draft.revision, 4);
    assert.equal(published.published.revision, 1);
    assert.equal(published.history.length, 1);
    const rolledBack = await model.rollback(published.history[0].id, published.draft.revision, 5);
    assert.equal(rolledBack.published.revision, 2);
    assert.equal(rolledBack.published.layouts.desktop.widgets[0].type, 'continueWatching');
});

test('システム標準の同一 revision は複数モデル間でも永続 CAS で競合する', async () => {
    let stored = null;
    let updatedAt = 0;
    const db = {
        getEntry: async () => stored === null ? null : { value: stored, updatedAt },
        compareAndSwap: async (_key, expectedUpdatedAt, value) => {
            if (expectedUpdatedAt === null ? stored !== null : stored === null || expectedUpdatedAt !== updatedAt) return false;
            stored = structuredClone(value);
            updatedAt = Math.max(Date.now(), updatedAt + 1);
            return true;
        },
    };
    const first = new DashboardLayoutSettingsModel(db);
    const second = new DashboardLayoutSettingsModel(db);
    const results = await Promise.allSettled([
        first.saveDraft(makeLayouts(), 0, 1),
        second.saveDraft(makeLayouts(), 0, 2),
    ]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.match(results.find(result => result.status === 'rejected').reason.message, /DashboardDefaultsConflict/);
    assert.equal(stored.systemLayouts.draft.revision, 1);
});

test('SQLite 接続だけは書き込み transaction を直列化し、MySQL pool は並行実行する', async () => {
    const measureMaxActiveTransactions = async type => {
        const rows = new Map();
        let activeTransactions = 0;
        let maxActiveTransactions = 0;
        const repository = {
            findOneBy: async ({ userId }) => rows.get(userId) ?? null,
            create: value => value,
            insert: async entity => {
                rows.set(entity.userId, entity);
                return { identifiers: [{ userId: entity.userId }] };
            },
        };
        const manager = { getRepository: () => repository };
        const connection = {
            options: { type },
            transaction: async callback => {
                activeTransactions++;
                maxActiveTransactions = Math.max(maxActiveTransactions, activeTransactions);
                await Promise.resolve();
                try {
                    return await callback(manager);
                } finally {
                    activeTransactions--;
                }
            },
        };
        const model = new ClientSettingsApiModel({ getConnection: async () => connection });
        await Promise.all([
            model.put(51, { source: 'sqlite-or-pool-test' }, 0),
            model.put(52, { source: 'sqlite-or-pool-test' }, 0),
        ]);
        return maxActiveTransactions;
    };

    assert.equal(await measureMaxActiveTransactions('better-sqlite3'), 1);
    assert.equal(await measureMaxActiveTransactions('sqlite'), 1);
    assert.equal(await measureMaxActiveTransactions('mysql'), 2);
});
