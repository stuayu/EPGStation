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
    const source = fs.readFileSync(file, 'utf8');
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const module = { exports: {} };
    cache.set(file, module);
    const requireFrom = id => id.startsWith('.') ? load(path.resolve(path.dirname(file), `${id}.ts`)) : clientRequire(id);
    new Function('require', 'module', 'exports', outputText)(requireFrom, module, module.exports);
    return module.exports;
}

const builderDir = path.resolve(__dirname, '../../client/src/components/dashboard/builder');
const ops = load(path.join(builderDir, 'DashboardEditOps.ts'));
const { DashboardEditSession } = load(path.join(builderDir, 'DashboardEditSession.ts'));
const emptyLayouts = () => Object.fromEntries(['desktop', 'tablet', 'mobile'].map(device => [device, { schemaVersion: 1, revision: 0, widgets: [] }]));
const widget = (id, x, y, w = 2, h = 2) => ({ id, type: 'section', x, y, w, h, settings: {} });

test('collision settlement is deterministic by code-point ID and retains a pinned rectangle', () => {
    const colliding = [widget('a', 0, 0), widget('B', 0, 0)];
    const settled = ops.settleWidgets(colliding, null);
    assert.deepEqual(settled.map(item => [item.id, item.y]).sort((a, b) => a[1] - b[1]), [['B', 0], ['a', 2]]);
    assert.deepEqual(ops.settleWidgets(colliding, null), settled);

    const moved = ops.settleWidgets([widget('pinned', 0, 4), widget('other', 0, 4)], 'pinned');
    assert.deepEqual(moved.map(item => [item.id, item.y]).sort((a, b) => a[1] - b[1]), [['pinned', 4], ['other', 6]]);
});

test('device layouts remain separate and GridStack rectangles match CSS grid geometry', () => {
    const layouts = emptyLayouts();
    layouts.desktop.widgets = [widget('wide', 2, 1, 4, 3)];
    const copy = ops.copyDeviceLayout(layouts, 'desktop', 'mobile');
    assert.deepEqual(copy.desktop.widgets, layouts.desktop.widgets);
    assert.deepEqual(copy.tablet.widgets, []);
    assert.equal(copy.mobile.widgets[0].x, 0);
    assert.equal(copy.mobile.widgets[0].w, 4);

    const canvas = fs.readFileSync(path.join(builderDir, 'DashboardCanvas.vue'), 'utf8');
    const adapter = fs.readFileSync(path.join(builderDir, 'GridStackAdapter.vue'), 'utf8');
    assert.match(canvas, /gridTemplateColumns: `repeat\(\$\{this\.columns\}, minmax\(0, 1fr\)\)`/);
    assert.match(canvas, /gridAutoRows: `\$\{DASHBOARD_CELL_HEIGHT_PX\}px`/);
    assert.match(adapter, /cellHeight: DASHBOARD_CELL_HEIGHT_PX/);
    assert.match(adapter, /margin: 0/);
    assert.match(canvas, /gridColumn: `\$\{cell\.rect\.x \+ 1\} \/ span \$\{cell\.rect\.w\}`/);
    assert.match(canvas, /gridRow: `\$\{cell\.rect\.y \+ 1\} \/ span \$\{cell\.rect\.h\}`/);
});

test('edit history keeps breakpoints independent and save, cancel, reset, and import semantics', () => {
    const initial = emptyLayouts();
    initial.desktop.widgets = [widget('desktop-widget', 0, 0)];
    const session = new DashboardEditSession(initial);
    const changed = { ...session.layouts, mobile: { ...session.layouts.mobile, widgets: [widget('mobile-widget', 0, 0)] } };
    assert.equal(session.commit(changed), true);
    assert.deepEqual(session.changedDevices(), ['mobile']);
    assert.equal(session.isDirty(), true);
    assert.equal(session.undo(), true);
    assert.deepEqual(session.changedDevices(), []);
    assert.equal(session.redo(), true);
    assert.deepEqual(session.changedDevices(), ['mobile']);
    session.rebase(session.layouts);
    assert.equal(session.isDirty(), false);
    assert.equal(session.canUndo, false);
    assert.equal(session.canRedo, false);

    const builder = fs.readFileSync(path.join(builderDir, 'DashboardBuilder.vue'), 'utf8');
    assert.match(builder, /public onSave\(\): void[\s\S]*?changedDevices: this\.session\.changedDevices\(\)/);
    assert.match(builder, /public onCancel\(\): void[\s\S]*?this\.askConfirm\('cancel'/);
    assert.match(builder, /public onResetTokenChanged\(\): void[\s\S]*?this\.session\.rebase\(this\.layouts\)/);
    assert.match(builder, /public importJsonText\(\): void[\s\S]*?validateDashboardLayout\(parsed\)/);
    assert.match(builder, /this\.commitDevice\(layout\)/);
    assert.match(builder, /public onBeforeUnload\(event: BeforeUnloadEvent\): void/);
    assert.match(builder, /public onKeydown\(event: KeyboardEvent\): void/);
    assert.doesNotMatch(builder, /private readonly on(?:BeforeUnload|Keydown)\s*=/);
});

test('GridStack stays an editing-only geometry adapter with Vue-owned nodes and cleanup', () => {
    const adapter = fs.readFileSync(path.join(builderDir, 'GridStackAdapter.vue'), 'utf8');
    const canvas = fs.readFileSync(path.join(builderDir, 'DashboardCanvas.vue'), 'utf8');
    assert.match(canvas, /<GridStackAdapter\s+v-if="editing"/);
    assert.match(canvas, /v-for="cell in visibleCells"[\s\S]*?class="grid-stack-item"[\s\S]*?:key="cell\.widget\.id"/);
    assert.match(adapter, /import\('gridstack'\)/);
    assert.match(adapter, /grid\.makeWidget\(el,/);
    assert.match(adapter, /grid\.removeAll\(false, false\)/);
    assert.match(adapter, /grid\?\.destroy\(false\)/);
    assert.match(adapter, /if \(this\.destroyed\) \{/);
});

test('drag, touch resize, and keyboard alternatives are wired in the editor', () => {
    const adapter = fs.readFileSync(path.join(builderDir, 'GridStackAdapter.vue'), 'utf8');
    const canvas = fs.readFileSync(path.join(builderDir, 'DashboardCanvas.vue'), 'utf8');
    const properties = fs.readFileSync(path.join(builderDir, 'WidgetProperties.vue'), 'utf8');
    const builder = fs.readFileSync(path.join(builderDir, 'DashboardBuilder.vue'), 'utf8');
    assert.match(adapter, /handle: '\.dash-drag-handle', scroll: true/);
    assert.match(adapter, /alwaysShowResizeHandle: this\.touchMode \? true : false/);
    assert.match(canvas, /event\.shiftKey[\s\S]*?this\.\$emit\('resize'/);
    assert.match(canvas, /ArrowLeft:[\s\S]*?ArrowDown:/);
    assert.match(canvas, /event\.key === 'Delete' \|\| event\.key === 'Backspace'/);
    assert.match(properties, /aria-label="上へ移動"[\s\S]*?aria-label="右へ移動"/);
    assert.match(properties, /aria-label="幅を広げる"[\s\S]*?aria-label="高さを上げる"/);
    assert.match(builder, /:touch-mode="true"/);
});

test('restoring presets preserves other draft changes and tracks inheritance through undo and redo', () => {
    const initial = emptyLayouts();
    const defaults = emptyLayouts();
    const session = new DashboardEditSession(initial);
    session.commit({ ...session.layouts, tablet: { ...initial.tablet, widgets: [widget('new', 0, 0)] } });
    session.restore(defaults, ['desktop']);
    assert.deepEqual(session.changedDevices(), ['desktop', 'tablet']);
    assert.deepEqual(session.restoredDevices(), ['desktop']);
    assert.equal(session.layouts.tablet.widgets[0].id, 'new');
    session.undo();
    assert.deepEqual(session.changedDevices(), ['tablet']);
    session.redo();
    session.commit({ ...session.layouts, desktop: { ...initial.desktop, widgets: [widget('custom', 0, 0)] } });
    assert.deepEqual(session.restoredDevices(), []);
});
