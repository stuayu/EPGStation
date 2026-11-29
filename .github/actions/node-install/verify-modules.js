'use strict';
// 復元した node_modules が lock と一致し、native addon を読み込めるかを検査する。作業ディレクトリは package-lock.json のある場所。
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

/**
 * npm が node_modules へ書く記録 (.package-lock.json) と lock を照合する。
 * @param {string} dir package-lock.json のあるディレクトリ
 * @return {string[]} 食い違いの説明 (空なら一致)
 */
function compareLock(dir) {
    const lock = JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8')).packages;
    const hidden = JSON.parse(fs.readFileSync(path.join(dir, 'node_modules/.package-lock.json'), 'utf8')).packages;
    const problems = [];
    for (const [name, want] of Object.entries(lock)) {
        if (name === '' || want.link === true) continue;
        const got = hidden[name];
        if (got === undefined) {
            // 対象外の OS の任意依存と、任意の peer 依存は入らない
            if (want.optional !== true && want.devOptional !== true && want.peer !== true) problems.push(`missing: ${name}`);
            continue;
        }
        if (got.version !== want.version || got.resolved !== want.resolved || got.integrity !== want.integrity) problems.push(`differs: ${name}`);
        if (!fs.existsSync(path.join(dir, name, 'package.json'))) problems.push(`no files: ${name}`);
    }
    for (const name of Object.keys(hidden)) if (lock[name] === undefined) problems.push(`unexpected: ${name}`);
    return problems;
}

/**
 * native addon (better-sqlite3) を実際に動かす。依存に無ければ何もしない。
 * @param {string} dir
 */
function checkNative(dir) {
    if (!fs.existsSync(path.join(dir, 'node_modules/better-sqlite3'))) return;
    const Database = createRequire(path.resolve(dir, 'package.json'))('better-sqlite3');
    const db = new Database(':memory:');
    if (db.prepare('SELECT 1 AS n').get().n !== 1) throw new Error('better-sqlite3 returned an unexpected value');
    db.close();
}

module.exports = { compareLock, checkNative };

if (require.main === module) {
    try {
        const problems = compareLock(process.cwd());
        if (problems.length > 0) throw new Error(problems.slice(0, 10).join(', '));
        checkNative(process.cwd());
        console.log('node_modules matches package-lock.json');
    } catch (err) {
        console.error(err.message);
        process.exitCode = 1;
    }
}
