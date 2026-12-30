'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
clientRequire('reflect-metadata');

function loadTs(absolutePath, cache = new Map()) {
    if (cache.has(absolutePath)) return cache.get(absolutePath).exports;
    const source = fs.readFileSync(absolutePath, 'utf8');
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true },
    });
    const loaded = { exports: {} };
    cache.set(absolutePath, loaded);
    const dir = path.dirname(absolutePath);
    const requireFrom = id => {
        if (!id.startsWith('.')) return clientRequire(id);
        const base = path.resolve(dir, id);
        if (base.endsWith('.mjs')) return require(base);
        return loadTs(`${base}.ts`, cache);
    };
    new Function('require', 'module', 'exports', outputText)(requireFrom, loaded, loaded.exports);
    return loaded.exports;
}

const ToruDisplaySettingStorageModel = loadTs(
    path.resolve(__dirname, '../../client/src/model/storage/toru/ToruDisplaySettingStorageModel.ts'),
).default;

test('トル数の集計範囲は全国を既定にし、既存の設定へ安全に追加する', () => {
    let stored = { guide: 'hidden' };
    const saved = [];
    const model = new ToruDisplaySettingStorageModel({
        get: () => stored,
        set: (_key, value) => {
            stored = value;
            saved.push(value);
        },
    });

    assert.deepEqual(model.getSavedValue(), { guide: 'hidden', countMode: 'national' });
    assert.deepEqual(model.tmp, { guide: 'hidden', countMode: 'national' });
    assert.deepEqual(saved.at(-1), { guide: 'hidden', countMode: 'national' });
});
