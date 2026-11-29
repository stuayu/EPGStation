'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const { DataSource } = require('typeorm');
const { test } = require('node:test');
const AppSetting = require('../../dist/db/entities/AppSetting').default;
const ClientSetting = require('../../dist/db/entities/ClientSetting').default;
const AppSettingDB = require('../../dist/model/db/AppSettingDB').default;
const ClientSettingsApiModel = require('../../dist/model/api/clientSettings/ClientSettingsApiModel').default;
const DashboardLayoutSettingsModel = require('../../dist/model/api/dashboard/DashboardLayoutSettingsModel').default;

const hiddenLayout = (widgets, hidden) => ({
    schemaVersion: 1,
    revision: 0,
    widgets: widgets.map(widget => ({ ...widget, ...(hidden === undefined ? {} : { hidden }) })),
});
const logger = { getLogger: () => ({ system: { error() {} } }) };

test('AppSetting と ClientSetting の CAS は SQLite に永続化され、隠し widget と予約キーを保持する', async () => {
    const dataSource = new DataSource({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: [AppSetting, ClientSetting],
        synchronize: true,
        logging: false,
    });
    await dataSource.initialize();
    try {
        const operation = { getConnection: async () => dataSource };
        const appSettingsDb = new AppSettingDB(operation, logger);
        const systemA = new DashboardLayoutSettingsModel(appSettingsDb);
        const systemB = new DashboardLayoutSettingsModel(appSettingsDb);
        const initial = await systemA.getAdminState();
        const layouts = structuredClone(initial.draft.layouts);
        layouts.desktop = hiddenLayout(layouts.desktop.widgets, true);

        const initialDraftWrites = await Promise.allSettled([
            systemA.saveDraft(layouts, initial.draft.revision, 1),
            systemB.saveDraft(layouts, initial.draft.revision, 2),
        ]);
        assert.equal(initialDraftWrites.filter(result => result.status === 'fulfilled').length, 1);
        assert.equal(initialDraftWrites.filter(result => result.status === 'rejected').length, 1);
        let state = await systemA.getAdminState();
        assert.equal(state.draft.revision, 1);
        assert.equal(state.draft.layouts.desktop.widgets.every(widget => widget.hidden === true), true);

        const concurrentDraftWrites = await Promise.allSettled([
            systemA.saveDraft(layouts, state.draft.revision, 1),
            systemB.saveDraft(layouts, state.draft.revision, 2),
        ]);
        assert.equal(concurrentDraftWrites.filter(result => result.status === 'fulfilled').length, 1);
        assert.equal(concurrentDraftWrites.filter(result => result.status === 'rejected').length, 1);
        state = await systemA.getAdminState();
        const publishResults = await Promise.allSettled([
            systemA.publish(state.draft.revision, 1),
            systemB.publish(state.draft.revision, 2),
        ]);
        assert.equal(publishResults.filter(result => result.status === 'fulfilled').length, 1);
        state = await systemA.getAdminState();
        assert.equal(state.published.layouts.desktop.widgets.every(widget => widget.hidden === true), true);
        assert.equal(state.history.length, 1);

        await appSettingsDb.upsert({ dashboard: { unrelated: true } });
        assert.equal((await systemB.getPublished()).layouts.desktop.widgets.every(widget => widget.hidden === true), true);

        const userA = new ClientSettingsApiModel(operation);
        const userB = new ClientSettingsApiModel(operation);
        const value = {
            mode: 'custom',
            layout: hiddenLayout([{ id: 'custom-hidden', type: 'section', x: 0, y: 0, w: 1, h: 1, settings: {}, settingsSchemaVersion: 1 }], true),
            baseDefaultRevision: state.published.revision,
            updatedAt: 0,
            revision: 0,
        };
        const personalWrites = await Promise.allSettled([
            userA.putDashboardLayout(7, 'desktop', value, 0),
            userB.putDashboardLayout(7, 'desktop', value, 0),
        ]);
        assert.equal(
            personalWrites.filter(result => result.status === 'fulfilled').length,
            1,
            JSON.stringify(personalWrites.map(result => result.status === 'rejected' ? result.reason.message : 'fulfilled')),
        );
        assert.equal(personalWrites.filter(result => result.status === 'rejected').length, 1);
        const personal = await userA.getDashboardLayouts(7);
        assert.equal(personal.desktop.layout.widgets[0].hidden, true);
        await userB.putDashboardLayout(7, 'mobile', { ...value, layout: hiddenLayout(value.layout.widgets, false) }, 0);
        const syncState = await userA.get(7);
        await userA.put(7, { settings: { themeColor: 'navy' } }, syncState.updatedAt);
        assert.equal((await userA.getDashboardLayouts(7)).desktop.layout.widgets[0].hidden, true);
        assert.equal((await userA.getDashboardLayouts(8)).desktop.mode, 'inherit');
        await assert.rejects(userA.put(7, { dashboardLayouts: {} }, syncState.updatedAt), /InvalidClientSettings/);

        const mixedWrites = await Promise.allSettled([
            userA.put(15, { settings: { themeColor: 'blue' } }, 0),
            userB.putDashboardLayout(16, 'desktop', value, 0),
            userA.put(17, { settings: { themeColor: 'green' } }, 0),
        ]);
        assert.deepEqual(
            mixedWrites.map(result => result.status),
            ['fulfilled', 'fulfilled', 'fulfilled'],
            JSON.stringify(mixedWrites.map(result => result.status === 'rejected' ? result.reason.message : 'fulfilled')),
        );
        assert.deepEqual((await userA.get(15)).settings, { settings: { themeColor: 'blue' } });
        assert.equal((await userB.getDashboardLayouts(16)).desktop.revision, 1);
        assert.deepEqual((await userA.get(17)).settings, { settings: { themeColor: 'green' } });

        const sameUserState = await userA.get(7);
        const sameUserWrites = await Promise.allSettled([
            userA.put(7, { settings: { themeColor: 'navy' } }, sameUserState.updatedAt),
            userB.putDashboardLayout(7, 'tablet', value, 0),
        ]);
        assert.deepEqual(
            sameUserWrites.map(result => result.status),
            ['fulfilled', 'fulfilled'],
            JSON.stringify(sameUserWrites.map(result => result.status === 'rejected' ? result.reason.message : 'fulfilled')),
        );
        assert.deepEqual((await userA.get(7)).settings.settings, { themeColor: 'navy' });
        assert.equal((await userA.getDashboardLayouts(7)).tablet.revision, 1);
    } finally {
        await dataSource.destroy();
    }
});
