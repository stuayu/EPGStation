'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, it } = require('node:test');
const { pathToFileURL } = require('node:url');

// 依存を持たない .mjs (ToruDisplayUtil.mjs のみ)
const load = relative => import(pathToFileURL(path.join(__dirname, '../../client/src', relative)).href);
const utilPromise = load('util/RankingDialogOption.mjs');

const program = (id, channelId) => ({ id, channelId, name: `番組${id}`, startAt: 1000, endAt: 2000 });
const channelOf = channelId => (channelId === 999 ? null : { id: channelId, name: `局${channelId}`, hasLogoData: true });

describe('ランキングから番組詳細を開く内容 (純粋関数)', async () => {
    const util = await utilPromise;

    it('局ごとの行が無ければ、代表 1 件だけを候補にする', () => {
        const item = { program: program(1, 10), reservation: 'unknown', toru: null };
        const option = util.buildRankingDialogOption(item, null, channelOf);
        assert.equal(option.program.id, 1);
        assert.equal(option.channel.id, 10);
        assert.deepEqual(option.alternatives.map(a => [a.program.id, a.relation]), [[1, 'simulcast']]);
        assert.equal('reserve' in option, false);
    });

    it('局ごとの行を選ぶと、その局の番組を開き、候補は全局の行にする', () => {
        const item = {
            program: program(1, 10),
            reservation: { status: 'manual', reserveIds: [7] },
            broadcasts: [
                { program: program(1, 10), reservation: { status: 'manual', reserveIds: [7] } },
                { program: program(2, 20), reservation: { status: 'unreserved', reserveIds: [] } },
            ],
        };
        const option = util.buildRankingDialogOption(item, 2, channelOf);
        assert.equal(option.program.id, 2);
        assert.equal(option.channel.id, 20);
        assert.equal('reserve' in option, false);
        assert.deepEqual(option.alternatives.map(a => a.program.id), [1, 2]);
        assert.equal(option.alternatives[0].reserve.reserveId, 7);
        assert.equal(option.alternatives[0].reserve.type, 'reserve');
        assert.equal(option.alternatives[1].reserve, undefined);
    });

    it('番組 ID 未指定なら代表を開く', () => {
        const item = {
            program: program(1, 10),
            reservation: 'unknown',
            broadcasts: [{ program: program(1, 10), reservation: 'unknown' }, { program: program(2, 20), reservation: 'unknown' }],
        };
        const option = util.buildRankingDialogOption(item, null, channelOf);
        assert.equal(option.program.id, 1);
        assert.equal(option.alternatives.length, 2);
    });

    it('同じ番組 ID の行は 1 件にまとめ、代表を先頭に残す', () => {
        const item = {
            program: program(1, 10),
            reservation: 'unknown',
            broadcasts: [{ program: program(1, 10), reservation: 'unknown' }, { program: program(1, 10), reservation: 'unknown' }],
        };
        const option = util.buildRankingDialogOption(item, 1, channelOf);
        assert.deepEqual(option.alternatives.map(a => a.program.id), [1]);
    });

    it('選んだ番組が候補に無ければ代表を開く。局が引けなければ channel は null', () => {
        const item = {
            program: program(1, 999),
            reservation: 'unknown',
            broadcasts: [{ program: program(1, 999), reservation: 'unknown' }, { program: program(3, 30), reservation: 'unknown' }],
        };
        const option = util.buildRankingDialogOption(item, 404, channelOf);
        assert.equal(option.program.id, 1);
        assert.equal(option.channel, null);
        assert.equal(option.alternatives[1].channel.id, 30);
    });

    it('予約の種類を対応づける (除外・重複・ルール)', () => {
        const item = {
            program: program(1, 10),
            reservation: { status: 'skipped', reserveIds: [11] },
            broadcasts: [
                { program: program(1, 10), reservation: { status: 'skipped', reserveIds: [11] } },
                { program: program(2, 20), reservation: { status: 'rule', reserveIds: [12], ruleId: 4 } },
                { program: program(3, 30), reservation: { status: 'duplicate', reserveIds: [13] } },
            ],
        };
        const option = util.buildRankingDialogOption(item, 1, channelOf);
        assert.deepEqual(option.alternatives.map(a => a.reserve.type), ['skip', 'reserve', 'overlap']);
        assert.equal(option.alternatives[1].reserve.ruleId, 4);
    });
});
