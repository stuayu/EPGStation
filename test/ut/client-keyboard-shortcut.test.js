'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');

// client の TS を transpile して読む (client-media-session.test.js と同じ方式)。相対 import は同じ方法で解決する
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const moduleCache = new Map();

function resolveTsPath(base) {
    for (const candidate of [base, `${base}.ts`, path.join(base, 'index.ts')]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
    throw new Error(`module not found: ${base}`);
}

function loadModule(absolutePath) {
    if (moduleCache.has(absolutePath)) return moduleCache.get(absolutePath).exports;
    const source = fs.readFileSync(absolutePath, 'utf8');
    const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
    const loaded = { exports: {} };
    moduleCache.set(absolutePath, loaded);
    const dir = path.dirname(absolutePath);
    const requireFrom = (id) => (id.startsWith('.') ? loadModule(resolveTsPath(path.resolve(dir, id))) : clientRequire(id));
    new Function('require', 'module', 'exports', outputText)(requireFrom, loaded, loaded.exports);
    return loaded.exports;
}

const keyboard = loadModule(path.resolve(__dirname, '../../client/src/util/media/KeyboardShortcutController.ts'));
const pip = loadModule(path.resolve(__dirname, '../../client/src/util/media/DocumentPipController.ts'));
const shortcutUtil = loadModule(path.resolve(__dirname, '../../src/util/VideoShortcutUtil.ts'));
const KeyboardShortcutController = keyboard.default;
const DocumentPipController = pip.default;

/** KeyboardEvent の代用 (preventDefault / stopPropagation の呼び出しを記録する) */
function fakeKeyEvent(code, options = {}) {
    return {
        code,
        shiftKey: options.shiftKey === true,
        ctrlKey: options.ctrlKey === true,
        altKey: options.altKey === true,
        metaKey: options.metaKey === true,
        repeat: options.repeat === true,
        isComposing: options.isComposing === true,
        keyCode: options.keyCode,
        target: options.target ?? { tagName: 'DIV', isContentEditable: false },
        defaultPrevented: false,
        propagationStopped: false,
        preventDefault() {
            this.defaultPrevented = true;
        },
        stopPropagation() {
            this.propagationStopped = true;
        },
    };
}

/** addEventListener / removeEventListener の呼び出しを記録する document */
function fakeDocument() {
    const listeners = [];
    return {
        listeners,
        addEventListener(type, fn, capture) {
            listeners.push({ type, fn, capture });
        },
        removeEventListener(type, fn) {
            const index = listeners.findIndex(item => item.type === type && item.fn === fn);
            if (index >= 0) listeners.splice(index, 1);
        },
    };
}

function controllerWith(handlers, options = {}) {
    return new KeyboardShortcutController({
        kind: options.kind ?? 'recorded',
        isEnabled: options.isEnabled ?? (() => true),
        handlers,
        ...(options.definitions === undefined ? {} : { definitions: options.definitions }),
    });
}

const resolveFor = (kind) => (code, options = {}) =>
    keyboard.resolveKeyboardShortcut({ code, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...options }, kind);

test('resolveKeyboardShortcut maps the aliases K / M / P / N', () => {
    const resolve = resolveFor('recorded');
    assert.equal(resolve('KeyK').action, 'togglePlay');
    assert.equal(resolve('KeyM').action, 'toggleMute');
    assert.equal(resolve('KeyP').action, 'togglePip');
    assert.equal(resolve('KeyN').action, 'nextEpisode');
});

test('keys that already belong to the existing handlers are not defined (left to BaseVideo / DPlayer)', () => {
    // 既存の視聴画面のキーは奪わない。定義があると既存の処理より先に効いてしまうため、ここでは解決されないことを確認する
    const resolve = resolveFor('recorded');
    for (const code of ['Space', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'KeyF', 'KeyC', 'KeyD', 'KeyS', 'KeyQ', 'KeyE', 'KeyI']) {
        assert.equal(resolve(code), null, code);
    }
    assert.equal(resolve('ArrowLeft', { shiftKey: true }), null);
    assert.equal(resolve('KeyC', { shiftKey: true }), null);
});

test('resolveKeyboardShortcut ignores Ctrl / Alt / Meta / Shift combinations and IME composition', () => {
    const resolve = resolveFor('recorded');
    assert.equal(resolve('KeyM', { ctrlKey: true }), null);
    assert.equal(resolve('KeyM', { altKey: true }), null);
    assert.equal(resolve('KeyM', { metaKey: true }), null);
    assert.equal(resolve('KeyM', { shiftKey: true }), null);
    assert.equal(resolve('KeyM', { isComposing: true }), null);
    assert.equal(resolve('KeyM', { keyCode: 229 }), null);
});

test('target filter: next episode is recorded-only, play / mute / PiP work for live too', () => {
    const live = resolveFor('live');
    assert.equal(live('KeyN'), null);
    assert.equal(live('KeyK').action, 'togglePlay');
    assert.equal(live('KeyM').action, 'toggleMute');
    assert.equal(live('KeyP').action, 'togglePip');
});

test('every definition has a matching alias in the shared help list, and every alias has a definition', () => {
    const aliasCodes = shortcutUtil.VIDEO_SHORTCUTS.filter(item => item.code !== undefined)
        .map(item => item.code)
        .sort();
    const definitionCodes = keyboard.KEYBOARD_SHORTCUT_DEFINITIONS.map(item => item.code).sort();
    assert.deepEqual(definitionCodes, aliasCodes);
    for (const definition of keyboard.KEYBOARD_SHORTCUT_DEFINITIONS) {
        const alias = shortcutUtil.VIDEO_SHORTCUTS.find(item => item.code === definition.code);
        assert.equal(alias.recordedOnly === true, definition.target === 'recorded', definition.code);
    }
});

test('controller definitions are derived from the shared help definitions', () => {
    const aliases = shortcutUtil.VIDEO_SHORTCUTS.filter(item => item.code !== undefined);
    assert.deepEqual(aliases.map(item => [item.code, item.action]), [
        ['KeyK', 'togglePlay'], ['KeyM', 'toggleMute'], ['KeyP', 'togglePip'], ['KeyN', 'nextEpisode'],
    ]);
    for (const definition of keyboard.KEYBOARD_SHORTCUT_DEFINITIONS) {
        const alias = aliases.find(item => item.code === definition.code);
        assert.equal(definition.action, alias.action);
    }
});

test('help list hides the aliases when the setting is OFF, and hides recorded-only ones for live', () => {
    const keysOf = items => items.map(item => item.keys);
    const recordedOn = keysOf(shortcutUtil.getVideoShortcutHelpItems({ kind: 'recorded', keyboardShortcutEnabled: true }));
    for (const key of ['K', 'M', 'P', 'N']) assert.ok(recordedOn.includes(key), `recorded ON should list ${key}`);

    const off = keysOf(shortcutUtil.getVideoShortcutHelpItems({ kind: 'recorded', keyboardShortcutEnabled: false }));
    for (const key of ['K', 'M', 'P', 'N']) assert.ok(!off.includes(key), `setting OFF should hide ${key}`);
    // 既存の項目は設定に関係なく残る
    assert.ok(off.includes('Space') && off.includes('Shift + C') && off.includes('Q'));

    const liveOn = keysOf(shortcutUtil.getVideoShortcutHelpItems({ kind: 'live', keyboardShortcutEnabled: true }));
    assert.ok(liveOn.includes('K') && liveOn.includes('M') && liveOn.includes('P'));
    assert.ok(!liveOn.includes('N'));
});

test('editable targets (input / textarea / select / contenteditable / Vuetify fields) are not intercepted', () => {
    assert.equal(keyboard.isEditableKeyboardTarget({ tagName: 'INPUT' }), true);
    assert.equal(keyboard.isEditableKeyboardTarget({ tagName: 'textarea' }), true);
    assert.equal(keyboard.isEditableKeyboardTarget({ tagName: 'SELECT' }), true);
    assert.equal(keyboard.isEditableKeyboardTarget({ tagName: 'DIV', isContentEditable: true }), true);
    assert.equal(keyboard.isEditableKeyboardTarget({ tagName: 'DIV', closest: () => ({}) }), true);
    assert.equal(keyboard.isEditableKeyboardTarget({ tagName: 'DIV', closest: () => null }), false);
    assert.equal(keyboard.isEditableKeyboardTarget(null), false);
    assert.equal(keyboard.isEditableKeyboardTarget({ tagName: 'BUTTON' }), false);
});

test('handleKeydown runs the handler, consumes the key, and returns true', () => {
    let calls = 0;
    const controller = controllerWith({ togglePlay: () => calls++ });
    const event = fakeKeyEvent('KeyK');
    assert.equal(controller.handleKeydown(event), true);
    assert.equal(calls, 1);
    assert.equal(event.defaultPrevented, true);
    assert.equal(event.propagationStopped, true);
});

test('handleKeydown leaves input fields, IME composition, disabled setting and existing keys alone', () => {
    let calls = 0;
    const handlers = { toggleMute: () => calls++ };

    const inField = fakeKeyEvent('KeyM', { target: { tagName: 'INPUT' } });
    assert.equal(controllerWith(handlers).handleKeydown(inField), false);
    assert.equal(inField.defaultPrevented, false);
    assert.equal(inField.propagationStopped, false);

    const composing = fakeKeyEvent('KeyM', { isComposing: true });
    assert.equal(controllerWith(handlers).handleKeydown(composing), false);

    const disabled = fakeKeyEvent('KeyM');
    assert.equal(controllerWith(handlers, { isEnabled: () => false }).handleKeydown(disabled), false);
    assert.equal(disabled.defaultPrevented, false);

    // 既存のキー (Space) は定義が無いので触らない
    const space = fakeKeyEvent('Space');
    assert.equal(controllerWith(handlers).handleKeydown(space), false);
    assert.equal(space.defaultPrevented, false);
    assert.equal(calls, 0);
});

test('handleKeydown does not consume keys whose action has no handler', () => {
    const controller = controllerWith({});
    const event = fakeKeyEvent('KeyK');
    assert.equal(controller.handleKeydown(event), false);
    assert.equal(event.defaultPrevented, false);
    assert.equal(event.propagationStopped, false);
});

test('handleKeydown: non-repeatable keys ignore auto-repeat but still consume the key', () => {
    let calls = 0;
    const controller = controllerWith({ toggleMute: () => calls++ });
    const repeated = fakeKeyEvent('KeyM', { repeat: true });
    assert.equal(controller.handleKeydown(repeated), true);
    assert.equal(calls, 0);
    assert.equal(repeated.defaultPrevented, true);
    assert.equal(controller.handleKeydown(fakeKeyEvent('KeyM')), true);
    assert.equal(calls, 1);
});

test('handleKeydown: a repeatable definition keeps acting while held', () => {
    let calls = 0;
    const definitions = [{ action: 'toggleMute', code: 'KeyM', repeatable: true, target: 'both' }];
    const controller = controllerWith({ toggleMute: () => calls++ }, { definitions });
    assert.equal(controller.handleKeydown(fakeKeyEvent('KeyM', { repeat: true })), true);
    assert.equal(controller.handleKeydown(fakeKeyEvent('KeyM', { repeat: true })), true);
    assert.equal(calls, 2);
});

test('handleKeydown contains handler errors and still reports the key as handled', () => {
    const originalError = console.error;
    let logged = 0;
    console.error = () => logged++;
    try {
        const controller = controllerWith({
            togglePip: () => {
                throw new Error('boom');
            },
        });
        assert.equal(controller.handleKeydown(fakeKeyEvent('KeyP')), true);
        assert.equal(logged, 1);
    } finally {
        console.error = originalError;
    }
});

test('attach / detach keep one capture listener per document and dispose removes all', () => {
    const controller = controllerWith({});
    const main = fakeDocument();
    const other = fakeDocument();
    controller.attach(main);
    controller.attach(main);
    assert.equal(main.listeners.length, 1);
    assert.equal(main.listeners[0].capture, true);
    assert.equal(controller.attachedCount(), 1);

    controller.attach(other);
    controller.detach(other);
    assert.equal(other.listeners.length, 0);

    controller.dispose();
    assert.equal(main.listeners.length, 0);
    assert.equal(controller.attachedCount(), 0);
    controller.dispose();
});

test('attachPictureInPictureDocument moves the listener to the PiP window document', () => {
    const controller = controllerWith({});
    const main = fakeDocument();
    const pipA = fakeDocument();
    const pipB = fakeDocument();
    controller.attach(main);
    controller.attachPictureInPictureDocument(pipA);
    assert.equal(pipA.listeners.length, 1);
    controller.attachPictureInPictureDocument(pipB);
    assert.equal(pipA.listeners.length, 0);
    assert.equal(pipB.listeners.length, 1);
    controller.attachPictureInPictureDocument(null);
    assert.equal(pipB.listeners.length, 0);
    assert.equal(main.listeners.length, 1);
});

test('the listener installed on a document runs handleKeydown with the event', () => {
    let calls = 0;
    const controller = controllerWith({ togglePlay: () => calls++ });
    const doc = fakeDocument();
    controller.attach(doc);
    doc.listeners[0].fn(fakeKeyEvent('KeyK'));
    assert.equal(calls, 1);
});

test('Document PiP reports the window document on open and null on close (keyboard listener follows)', async () => {
    const pipDocument = { body: { style: {}, append() {}, insertBefore() {} }, head: { append() {} }, createElement: () => ({ style: {} }) };
    const pipWindow = {
        document: pipDocument,
        listeners: {},
        addEventListener(type, fn) {
            this.listeners[type] = fn;
        },
        removeEventListener() {},
        close() {},
    };
    const events = [];
    const pipController = new DocumentPipController({
        isNative: false,
        api: { requestWindow: async () => pipWindow },
        sourceDocument: null,
        onDocumentChanged: doc => events.push(doc === null ? 'null' : doc === pipDocument ? 'pip' : 'other'),
    });
    assert.equal(await pipController.open({ layers: [], video: null }), true);
    pipController.close();
    assert.deepEqual(events, ['pip', 'null']);
});
