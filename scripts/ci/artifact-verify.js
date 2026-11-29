#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// 配布物の最上位ディレクトリ直下で禁止するもの (node_modules 内の同名ディレクトリは対象外)。
const TOP_LEVEL_FORBIDDEN = new Set(['.git', 'data', 'logs', 'recorded', '.env']);

// 配布物に必ず含めるエントリ。実行に必要な dist / client/dist / node_modules / 設定テンプレートと、
// build-manifest.txt (従来の 4 行) を EPGStation 側へ入れる。
const DISTRIBUTION = {
    EPGStation: {
        exact: ['EPGStation/dist/index.js', 'EPGStation/client/dist/index.html', 'EPGStation/package.json', 'EPGStation/api.yml', 'EPGStation/config/config.yml.template', 'EPGStation/config/config-win.yml.template', 'EPGStation/build-manifest.txt'],
        prefix: ['EPGStation/node_modules/'],
    },
    Mirakurun: {
        exact: ['Mirakurun/package.json'],
        prefix: ['Mirakurun/node_modules/'],
    },
};

/**
 * アーカイブ内のパスが配布物に含めてはいけないものか判定する。
 *
 * @param {string} name アーカイブ内のパス (区切りは / でも \ でもよい)
 * @return {boolean}
 */
function isForbiddenPath(name) {
    const parts = name.replace(/\\/g, '/').split('/').filter(Boolean);
    if (parts.length === 0) return false;
    const inModules = parts.includes('node_modules');
    if (parts.slice(0, 2).some(part => TOP_LEVEL_FORBIDDEN.has(part))) return true;
    if (!inModules && parts.includes('.git')) return true;
    if (parts.some((part, i) => part === 'client' && parts[i + 1] === 'node_modules')) return true;
    if (!inModules && parts.length >= 2 && parts[parts.length - 2] === 'config' && parts[parts.length - 1] === 'config.yml') return true;
    if (!inModules && /\.pem$/i.test(parts[parts.length - 1])) return true;
    return false;
}

/**
 * 配布物に必要なエントリが揃っているか検査する。
 *
 * @param {string} name アーカイブ名 (EPGStation-<os>.7z など)
 * @param {string[]} entries アーカイブ内のパス一覧
 */
function checkDistribution(name, entries) {
    const key = name.startsWith('EPGStation-') ? 'EPGStation' : 'Mirakurun';
    const normalized = entries.map(entry => entry.replace(/\\/g, '/'));
    for (const expected of DISTRIBUTION[key].exact) {
        if (!normalized.includes(expected)) throw new Error(`Missing distribution entry in ${name}: ${expected}`);
    }
    for (const prefix of DISTRIBUTION[key].prefix) {
        if (!normalized.some(entry => entry.startsWith(prefix))) throw new Error(`Missing distribution directory in ${name}: ${prefix}`);
    }
}

function sevenZip(args) {
    for (const cmd of ['7z', '7zz', '7za']) {
        const result = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
        if (result.error && result.error.code === 'ENOENT') continue;
        if (result.error) throw result.error;
        if (result.status !== 0) throw new Error(`7z failed: ${result.stderr || result.stdout}`);
        return result.stdout;
    }
    throw new Error('7z executable is required');
}

function fileHash(file) {
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(file, 'r');
    try {
        const buffer = Buffer.allocUnsafe(1024 * 1024);
        let bytes;
        while ((bytes = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, bytes));
        return hash.digest('hex');
    } finally {
        fs.closeSync(fd);
    }
}

/**
 * 成果物ディレクトリ (manifest, SHA256SUMS, アーカイブ) を検査する。
 * チェックサム不一致・manifest の不正・禁止物・配布物の欠落はすべて例外にする。
 *
 * @param {string} dir 成果物ディレクトリ
 * @return {true}
 */
function verifyArtifact(dir) {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'build-manifest.json'), 'utf8'));
    const d = manifest?.deterministic;
    const validHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
    const nonempty = value => typeof value === 'string' && value.trim().length > 0;
    const osNames = { Linux: 'ubuntu-latest', Windows: 'windows-latest', macOS: 'macOS-latest' };
    if (manifest?.schemaVersion !== 1 || !d || !/^[a-f0-9]{40,64}$/.test(d.commit || '') || !/^[a-f0-9]{40,64}$/.test(d.mirakurun || '') || !osNames[d.os] || !nonempty(d.arch) || !nonempty(d.node) || !nonempty(d.npm) || !validHash(d.lockHashes?.['package-lock.json']) || !validHash(d.lockHashes?.['client/package-lock.json']) || !validHash(d.buildConfigHash) || !nonempty(d.toolVersions?.git) || !nonempty(manifest.nondeterministic?.timestamp) || !Number.isFinite(Date.parse(manifest.nondeterministic.timestamp)) || !(manifest.nondeterministic.runId === null || nonempty(manifest.nondeterministic.runId))) throw new Error('Invalid manifest');
    const archives = d.archives;
    if (!archives || typeof archives !== 'object' || Array.isArray(archives) || !Object.keys(archives).length) throw new Error('Missing manifest archives');
    const sums = new Map();
    for (const line of fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8').split(/\r?\n/)) {
        if (!line) continue;
        const match = /^([a-fA-F0-9]{64}) [ *]([^/\\]+)$/.exec(line);
        if (!match || sums.has(match[2])) throw new Error('Invalid or duplicate checksum');
        sums.set(match[2], match[1].toLowerCase());
    }
    const names = Object.keys(archives);
    const expectedNames = [`EPGStation-${osNames[d.os]}.7z`, `Mirakurun-${osNames[d.os]}.7z`];
    if (names.length !== 2 || expectedNames.some(name => !Object.hasOwn(archives, name))) throw new Error('Invalid manifest archive names');
    for (const name of names) {
        if (name !== path.basename(name) || !name.endsWith('.7z') || !/^[a-f0-9]{64}$/.test(archives[name])) throw new Error('Invalid manifest archive');
        const actual = fileHash(path.join(dir, name));
        if (sums.get(name) !== actual || archives[name] !== actual) throw new Error(`Checksum mismatch: ${name}`);
        sevenZip(['t', path.join(dir, name)]);
        const listing = sevenZip(['l', '-slt', '-ba', path.join(dir, name)]);
        const entries = listing.split(/\r?\n/).filter(line => line.startsWith('Path = ')).map(line => line.slice(7));
        if (!entries.length) throw new Error(`Empty archive: ${name}`);
        for (const entry of entries) {
            if (isForbiddenPath(entry)) throw new Error(`Forbidden archive path: ${entry}`);
        }
        checkDistribution(name, entries);
    }
    for (const [name, expected] of sums) {
        if (names.includes(name)) continue;
        if (name !== 'build-manifest.json') throw new Error(`Unexpected checksum: ${name}`);
        const actual = fileHash(path.join(dir, name));
        if (expected !== actual) throw new Error(`Checksum mismatch: ${name}`);
    }
    return true;
}

if (require.main === module) {
    try {
        if (process.argv.length !== 3) throw new Error('Usage: artifact-verify.js <artifact-directory>');
        verifyArtifact(process.argv[2]);
        console.log('Artifact verified');
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
module.exports = { verifyArtifact, isForbiddenPath, DISTRIBUTION };
