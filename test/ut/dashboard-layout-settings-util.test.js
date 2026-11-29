'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const util = require('../../dist/model/api/dashboard/DashboardLayoutSettingsUtil');

const layout = (type = 'section', x = 0) => ({
    schemaVersion: 1,
    revision: 0,
    widgets: [{ id: `${type}-${x}`, type, x, y: 0, w: 1, h: 1, settings: {}, settingsSchemaVersion: 1 }],
});
const layouts = () => ({ desktop: layout('section', 0), tablet: layout('section', 0), mobile: layout('section', 0) });
const defaults = () => {
    const value = { schemaVersion: 1, revision: 1, layouts: layouts(), updatedAt: 10, updatedBy: 2 };
    return { published: structuredClone(value), draft: structuredClone(value), history: [] };
};

test('レイアウト検証は不正座標、重複ID、未知ウィジェット、prototype keyを拒否する', () => {
    assert.throws(() => util.validateDashboardLayout({ ...layout(), widgets: [{ ...layout().widgets[0], x: -1 }] }, 'desktop'), /geometry/);
    assert.throws(() => util.validateDashboardLayout({ ...layout(), widgets: [layout().widgets[0], layout().widgets[0]] }, 'desktop'), /duplicate/);
    assert.throws(() => util.validateDashboardLayout(layout('missing'), 'desktop', new Set(['section'])), /unsupported|unknown/);
    const polluted = JSON.parse('{"schemaVersion":1,"revision":0,"widgets":[{"id":"x","type":"section","x":0,"y":0,"w":1,"h":1,"settings":{"__proto__":{"polluted":true}}}]}');
    assert.throws(() => util.validateDashboardLayout(polluted, 'desktop'), /unsafe/);
    assert.throws(() => util.validateDashboardLayout({ ...layout(), widgets: Array.from({ length: 51 }, (_, n) => ({ ...layout().widgets[0], id: String(n), y: n })) }, 'desktop'), /50|widget/);
});

test('認証ユーザーと匿名モードの個人レイアウト適用は端末単位で独立する', () => {
    const { mergeDashboardPersonalLayouts } = util;
    const server = { desktop: { mode: 'custom', layout: layout('recording'), revision: 4 }, tablet: { mode: 'inherit', layout: null, revision: 2 }, mobile: { mode: 'inherit', layout: null, revision: 2 } };
    const local = { desktop: { mode: 'custom', layout: layout('storage'), revision: 5 }, tablet: server.tablet, mobile: server.mobile };
    const merged = mergeDashboardPersonalLayouts(server, local);
    assert.equal(merged.desktop.layout.widgets[0].type, 'storage');
    assert.equal(merged.tablet.revision, 2);
    assert.notEqual(merged, server);
});

test('下書き保存、公開、履歴、復元は競合を検出しながら公開値を原子的に更新する', () => {
    const start = defaults();
    const draft = util.saveDashboardDefaultsDraft(start, { ...layouts(), desktop: layout('toruRanking') }, 1, 20, 8);
    assert.equal(draft.published.layouts.desktop.widgets[0].type, 'section');
    assert.equal(draft.draft.layouts.desktop.widgets[0].type, 'toruRanking');
    assert.throws(() => util.saveDashboardDefaultsDraft(draft, layouts(), 1, 21, 8), /Conflict/);
    const published = util.publishDashboardDefaults(draft, 2, 30, 8);
    assert.equal(published.published.layouts.desktop.widgets[0].type, 'toruRanking');
    assert.equal(published.history.length, 1);
    const reverted = util.rollbackDashboardDefaults(published, 1, 2, 40, 9);
    assert.equal(reverted.published.layouts.desktop.widgets[0].type, 'section');
    assert.equal(reverted.published.revision, 3);
    assert.throws(() => util.publishDashboardDefaults(published, 1, 41, 9), /Conflict/);
});

test('個人設定の異なる端末変更はマージし、同じ端末変更はローカルを保持した競合として返す', () => {
    const { mergeDashboardPersonalLayouts, resolveDashboardLayoutConflict } = util;
    const base = { desktop: { mode: 'inherit', layout: null, revision: 2 }, tablet: { mode: 'inherit', layout: null, revision: 2 }, mobile: { mode: 'inherit', layout: null, revision: 2 } };
    const local = { ...base, desktop: { mode: 'custom', layout: layout('storage'), revision: 2 } };
    const remote = { ...base, mobile: { mode: 'custom', layout: layout('recording'), revision: 3 } };
    const merged = mergeDashboardPersonalLayouts(remote, local);
    assert.equal(merged.desktop.layout.widgets[0].type, 'storage');
    assert.equal(merged.mobile.layout.widgets[0].type, 'recording');
    const conflict = resolveDashboardLayoutConflict('desktop', local.desktop, { ...local.desktop, layout: layout('systemStatus'), revision: 3 });
    assert.equal(conflict.kind, 'conflict');
    assert.equal(conflict.local.layout.widgets[0].type, 'storage');
    assert.equal(conflict.server.layout.widgets[0].type, 'systemStatus');
});
