'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const cache = new Map();
function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
    const module = { exports: {} };
    cache.set(file, module);
    const requireFrom = id => id.startsWith('.') ? load(path.resolve(path.dirname(file), `${id}.ts`)) : clientRequire(id);
    new Function('require', 'module', 'exports', outputText)(requireFrom, module, module.exports);
    return module.exports;
}
const src = path.resolve(__dirname, '../../src/shared/dashboard');
const validation = load(path.join(src, 'DashboardLayoutValidation.ts'));
const types = load(path.join(src, 'DashboardLayoutTypes.ts'));
const registry = load(path.join(src, 'DashboardWidgetRegistry.ts'));
const editOps = load(path.resolve(__dirname, '../../client/src/components/dashboard/builder/DashboardEditOps.ts'));
const layout = widgets => ({ schemaVersion: 1, revision: 4, widgets });
const widget = (id = 'one', type = 'toruRanking', overrides = {}) => ({ id, type, x: 0, y: 0, w: 4, h: 3, settings: {}, ...overrides });

test('accepts supported layouts and normalizes current schema', () => {
    const result = validation.validateDashboardLayout(layout([widget()]));
    assert.deepEqual(result.errors, []);
    assert.equal(result.layout.schemaVersion, 1);
    assert.equal(result.layout.widgets[0].type, 'toruRanking');
    assert.equal(result.layout.widgets[0].settingsSchemaVersion, 1);
    assert.equal(result.migrated, false);
});

test('rejects duplicate IDs and invalid geometry while retaining unknown widget types', () => {
    assert.equal(validation.validateDashboardLayout(layout([widget(), widget()])).layout, null);
    const unavailable = widget('x', 'pluginWidget', { settings: { retained: 'value', nested: { option: 2 } }, settingsSchemaVersion: 7 });
    assert.equal(validation.validateDashboardLayout(layout([unavailable])).layout, null);
    assert.deepEqual(validation.validateDashboardLayout(layout([unavailable]), { allowUnknownStoredWidgets: true }).layout.widgets[0], unavailable);
    assert.equal(validation.validateDashboardLayout(layout([widget('x', 'section', { x: Infinity })])).layout, null);
    assert.equal(validation.validateDashboardLayout(layout([widget('x', 'section', { x: 10, w: 3 })])).layout, null);
    assert.equal(validation.validateDashboardLayout(layout([widget('x', 'section', { settings: { href: 'javascript:alert(1)' } })])).layout, null);
    assert.equal(validation.validateDashboardLayout(layout([widget('a', 'systemStatus'), widget('b', 'systemStatus')])).layout, null);
});

test('migrates supported widget settings versions and rejects unknown versions', () => {
    const old = layout([widget('a', 'toruRanking', { settingsSchemaVersion: 1 })]);
    assert.equal(validation.validateDashboardLayout(old).layout.widgets[0].settingsSchemaVersion, 1);
    assert.equal(validation.validateDashboardLayout(layout([widget('a', 'toruRanking', { settingsSchemaVersion: 2 })])).layout, null);
});

test('keeps old stored widgets visible and validates optional hidden as a top-level boolean', () => {
    const legacy = widget('legacy', 'section', { settingsSchemaVersion: undefined });
    const legacyResult = validation.validateDashboardLayout(layout([legacy]));
    assert.deepEqual(legacyResult.errors, []);
    assert.equal(Object.hasOwn(legacyResult.layout.widgets[0], 'hidden'), false);
    assert.equal(legacyResult.layout.widgets[0].settingsSchemaVersion, 1);

    const hidden = widget('hidden', 'section', { hidden: true, settings: { hidden: 'setting value' } });
    const result = validation.validateDashboardLayout(JSON.parse(JSON.stringify(layout([hidden]))));
    assert.deepEqual(result.errors, []);
    assert.equal(result.layout.widgets[0].hidden, true);
    assert.equal(result.layout.widgets[0].settings.hidden, 'setting value');
    const opaque = widget('opaque', 'pluginWidget', { hidden: true, settingsSchemaVersion: 7 });
    const opaqueResult = validation.validateDashboardLayout(layout([opaque]), { allowUnknownStoredWidgets: true });
    assert.deepEqual(opaqueResult.errors, []);
    assert.equal(opaqueResult.layout.widgets[0].hidden, true);
    assert.equal(validation.validateDashboardLayout(layout([widget('opaque', 'pluginWidget', { settings: { url: 'javascript:alert(1)' } })]), { allowUnknownStoredWidgets: true }).layout, null);
    assert.equal(validation.validateDashboardLayout(layout([widget('bad-hidden', 'section', { hidden: 'true' })])).layout, null);
    assert.equal(validation.validateDashboardLayout(layout([widget('bad-hidden', 'pluginWidget', { hidden: 1 })]), { allowUnknownStoredWidgets: true }).layout, null);
});

test('builder visibility toggle round-trips in the top-level hidden field and remains importable', () => {
    const source = layout([widget('builder-widget', 'section')]);
    const hidden = editOps.setWidgetHidden(source, 'builder-widget', true);
    assert.equal(hidden.ok, true);
    const serialized = JSON.stringify(hidden.layout);
    const parsed = JSON.parse(serialized);
    assert.equal(parsed.widgets[0].hidden, true);
    assert.equal(Object.hasOwn(parsed.widgets[0].settings, 'hidden'), false);
    assert.equal(editOps.isWidgetHidden(parsed.widgets[0]), true);
    const restored = validation.validateDashboardLayout(parsed);
    assert.deepEqual(restored.errors, []);
    assert.equal(restored.layout.widgets[0].hidden, true);
    const visible = editOps.setWidgetHidden(restored.layout, 'builder-widget', false);
    assert.equal(Object.hasOwn(visible.layout.widgets[0], 'hidden'), false);
});

test('limits widget count and serialized size', () => {
    assert.equal(validation.validateDashboardLayout(layout(Array.from({ length: 51 }, (_, i) => widget(String(i))))).layout, null);
    assert.equal(validation.validateDashboardLayout(layout([widget('x', 'section', { settings: { text: 'x'.repeat(260000) } })])).layout, null);
});

test('rejects prototype keys and normalizes broken per-device preferences to inherit', () => {
    const unsafe = JSON.parse('{"schemaVersion":1,"revision":0,"widgets":[{"id":"a","type":"section","x":0,"y":0,"w":2,"h":1,"settings":{"__proto__":{"polluted":true}}}]}');
    assert.equal(validation.validateDashboardLayout(unsafe).layout, null);
    const settings = validation.validateUserDashboardSettings({ layouts: { desktop: { mode: 'custom', layout: unsafe } } }, 123);
    assert.equal(settings.layouts.desktop.mode, 'inherit');
    assert.equal(settings.layouts.desktop.updatedAt, 123);
    assert.equal(settings.layouts.mobile.mode, 'inherit');
});

test('registry covers all supported widget types with device sizes and migration callbacks', () => {
    assert.equal(registry.dashboardWidgetRegistry && Object.keys(registry.dashboardWidgetRegistry).length, types.DASHBOARD_WIDGET_TYPES.length);
    for (const definition of Object.values(registry.dashboardWidgetRegistry)) {
        assert.equal(typeof definition.migrateSettings, 'function');
        assert.deepEqual(Object.keys(definition.defaultSize).sort(), ['desktop', 'mobile', 'tablet']);
        assert.equal(definition.migrateSettings(1, { a: 1 }).a, 1);
        assert.equal(definition.migrateSettings(0, {}), null);
    }
});

test('device-specific default, minimum, and maximum sizes are explicit and preserve existing defaults', () => {
    for (const definition of Object.values(registry.dashboardWidgetRegistry)) {
        assert.deepEqual(definition.minSize, {
            desktop: { w: 1, h: 1 }, tablet: { w: 1, h: 1 }, mobile: { w: 1, h: 1 },
        });
        assert.deepEqual(definition.maxSize, {
            desktop: { w: 12, h: 12 }, tablet: { w: 12, h: 12 }, mobile: { w: 12, h: 12 },
        });
        assert.deepEqual(definition.defaultSize.desktop, ['continueWatching', 'toruRanking', 'featuredPrograms', 'onAirPrograms', 'upcomingPrograms', 'recentRecordings'].includes(definition.type) ? { w: 6, h: 3 } : { w: 3, h: 3 });
        assert.deepEqual(definition.defaultSize.mobile, { w: 1, h: 2 });
        assert.deepEqual(definition.defaultSize.tablet, ['continueWatching', 'toruRanking', 'featuredPrograms', 'onAirPrograms', 'upcomingPrograms', 'recentRecordings'].includes(definition.type) ? { w: 4, h: 3 } : { w: 2, h: 3 });
    }
});

test('widget lookup accepts arbitrary strings and rejects invalid or prototype names', () => {
    assert.equal(registry.getDashboardWidgetDefinition('toruRanking').type, 'toruRanking');
    for (const type of ['missingWidget', '__proto__', 'prototype', 'constructor', '', null, undefined]) {
        assert.equal(registry.getDashboardWidgetDefinition(type), undefined);
    }
});
