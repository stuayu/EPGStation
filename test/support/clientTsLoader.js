'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

// クライアントの util は TypeScript のまま読む。TypeScript の transpile で CommonJS にし、
// 相対 import は同じ方法で読み込む (それ以外は client の依存解決に任せる)
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');

/**
 * client/src 配下の TypeScript モジュールを読み込む。
 * 戻り値は exports。同じ絶対パスは 1 回だけ評価する
 * @param {string} absolutePath 読み込む .ts の絶対パス
 * @return {object}
 */
function loadClientTs(absolutePath) {
    return loadInternal(absolutePath, new Map());
}

function resolveTsPath(base) {
    for (const candidate of [base, `${base}.ts`, path.join(base, 'index.ts')]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
    throw new Error(`module not found: ${base}`);
}

function loadInternal(absolutePath, cache) {
    if (cache.has(absolutePath)) return cache.get(absolutePath).exports;
    const source = fs.readFileSync(absolutePath, 'utf8');
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const loaded = { exports: {} };
    cache.set(absolutePath, loaded);
    const dir = path.dirname(absolutePath);
    const requireFrom = id => (id.startsWith('.') ? loadInternal(resolveTsPath(path.resolve(dir, id)), cache) : clientRequire(id));
    new Function('require', 'module', 'exports', outputText)(requireFrom, loaded, loaded.exports);
    return loaded.exports;
}

module.exports = { loadClientTs };
