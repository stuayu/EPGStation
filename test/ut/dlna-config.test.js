'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { resolveDlnaConfig } = require('../../dist/model/dlna/DlnaConfig');

test('DLNA は既定で無効で OS に応じた Python とルート基準のディレクトリを使う', () => {
    const env = { rootDir: path.resolve('example'), platform: 'win32' };
    const result = resolveDlnaConfig(undefined, env);
    assert.equal(result.enabled, false);
    assert.equal(result.pythonPath, 'python');
    assert.equal(result.sidecarDir, path.join(env.rootDir, 'dlna-sidecar'));
    assert.equal(result.discoverIntervalSec, 600);
    assert.equal(resolveDlnaConfig({}, { ...env, platform: 'linux' }).pythonPath, 'python3');
});

test('探索間隔とネットワーク設定を正規化する', () => {
    const env = { rootDir: path.resolve('example'), platform: 'linux' };
    const result = resolveDlnaConfig({ enabled: true, sidecarDir: 'custom', discoverIntervalSec: 1, interface: '192.168.1.2' }, env);
    assert.equal(result.enabled, true);
    assert.equal(result.sidecarDir, path.join(env.rootDir, 'custom'));
    assert.equal(result.discoverIntervalSec, 60);
    assert.equal(result.interface, '192.168.1.2');
    const invalid = resolveDlnaConfig({ discoverIntervalSec: 100000, interface: '999.1.1.1' }, env);
    assert.equal(invalid.discoverIntervalSec, 86400);
    assert.equal(invalid.interface, null);
    assert.equal(invalid.interfaceInvalid, true);
});
