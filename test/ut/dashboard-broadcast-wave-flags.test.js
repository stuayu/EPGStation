'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, it } = require('node:test');
const { pathToFileURL } = require('node:url');

// 型だけの import を持つ .ts は Node の型除去で直接読める
const load = relative => import(pathToFileURL(path.join(__dirname, '../../client/src', relative)).href);
const flagsPromise = load('components/dashboard/widgets/widgetScheduleFlags.ts');

const ROOT = path.join(__dirname, '../..');

describe('ダッシュボードの放送波フラグ (番組表 API の必須パラメータ)', async () => {
    const flags = await flagsPromise;

    it('api.yml で必須の放送波フラグ (GR/BS/CS/SKY/NW1〜40/BS4K/CS4K) を全て持つ', () => {
        const apiYml = fs.readFileSync(path.join(ROOT, 'api.yml'), 'utf8');
        // components/parameters の requiredXxx (name: X / required: true) を放送波だけ抜き出す
        const required = new Set();
        const pattern = /name: ((?:GR|BS|CS|SKY|BS4K|CS4K|NW\d+))\n\s+required: true/g;
        for (const match of apiYml.matchAll(pattern)) required.add(match[1]);
        assert.ok(required.has('BS4K') && required.has('CS4K'), 'api.yml の必須定義を読めていない');
        assert.deepEqual([...flags.BROADCAST_WAVE_FLAG_KEYS].sort(), [...required].sort());
    });

    it("'all' は全キーを true にする", () => {
        const result = flags.createBroadcastWaveFlags('all');
        for (const key of flags.BROADCAST_WAVE_FLAG_KEYS) assert.equal(result[key], true, key);
    });

    it("'BS4K' は BS4K だけを true にし、BS / CS へ読み替えない", () => {
        const result = flags.createBroadcastWaveFlags('BS4K');
        assert.equal(result.BS4K, true);
        assert.equal(result.BS, false);
        assert.equal(result.GR, false);
        assert.equal(result.CS4K, false);
    });

    it("'CS4K' は CS4K だけを true にする", () => {
        const result = flags.createBroadcastWaveFlags('CS4K');
        assert.equal(result.CS4K, true);
        assert.equal(result.CS, false);
        assert.equal(result.BS4K, false);
    });

    it("'NW' は NW1〜NW40 だけを true にする", () => {
        const result = flags.createBroadcastWaveFlags('NW');
        assert.equal(result.NW1, true);
        assert.equal(result.NW40, true);
        assert.equal(result.GR, false);
        assert.equal(result.BS4K, false);
    });

    it('放送局の判定は BS4K / CS4K を BS / CS と混同しない', () => {
        assert.equal(flags.matchesChannelType('BS', { channelType: 'BS4K' }), false);
        assert.equal(flags.matchesChannelType('BS4K', { channelType: 'BS4K' }), true);
        assert.equal(flags.matchesChannelType('CS4K', { channelType: 'CS4K' }), true);
        assert.equal(flags.matchesChannelType('NW', { channelType: 'NW19' }), true);
    });
});
