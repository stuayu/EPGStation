'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, it } = require('node:test');
const { pathToFileURL } = require('node:url');

// 依存を持たない .ts (型除去で直接読める)
const load = relative => import(pathToFileURL(path.join(__dirname, '../../client/src', relative)).href);
const utilPromise = load('util/ToruRankingRowUtil.ts');

// ローカル時刻で日時を作る (端末の時刻帯で判定する仕様のため)
const local = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();

describe('トル数ランキングの行 (表示用の純粋関数)', async () => {
    const util = await utilPromise;

    it('同じ番組 ID は 1 件にまとめ、先に出た方を残す。同名でも別番組 (別局) は残す', () => {
        const items = [
            { program: { id: 1, channelId: 400211, startAt: 0, endAt: 1 }, toru: { count: 10 } },
            { program: { id: 1, channelId: 400211, startAt: 0, endAt: 1 }, toru: { count: 99 } },
            { program: { id: 2, channelId: 3239123608, startAt: 0, endAt: 1 }, toru: { count: 5 } },
        ];
        const result = util.dedupeRankingItems(items);
        assert.deepEqual(result.map(i => i.program.id), [1, 2]);
        assert.equal(result[0].toru.count, 10);
    });

    it('局名が引ければ局名を、引けなければ NID / SID 表記にする (数字だけを出さない)', () => {
        assert.equal(util.resolveRankingChannelLabel(400211, 'BS11イレブン'), 'BS11イレブン');
        assert.equal(util.resolveRankingChannelLabel(400211, null), '不明な放送局 (NID 4 / SID 211)');
        assert.equal(util.resolveRankingChannelLabel(3239123608, ''), '不明な放送局 (NID 32391 / SID 23608)');
    });

    it('放送中は開始以上・終了未満で判定する', () => {
        const program = { id: 1, channelId: 1, startAt: 100, endAt: 200 };
        assert.equal(util.isRankingProgramOnAir(program, 100), true);
        assert.equal(util.isRankingProgramOnAir(program, 199), true);
        assert.equal(util.isRankingProgramOnAir(program, 200), false);
        assert.equal(util.isRankingProgramOnAir(program, 99), false);
    });

    it('日付の見出しは今日・明日・明後日、それ以降は M/D になる', () => {
        const now = local(2026, 11, 30, 17, 0);
        assert.equal(util.formatRankingDayLabel(local(2026, 11, 30, 23, 30), now), '今日');
        assert.equal(util.formatRankingDayLabel(local(2026, 12, 1, 0, 30), now), '明日');
        assert.equal(util.formatRankingDayLabel(local(2026, 12, 2, 5, 0), now), '明後日');
        assert.equal(util.formatRankingDayLabel(local(2026, 12, 5, 5, 0), now), '12/5');
    });

    it('時刻は「今日 HH:mm〜HH:mm」の形で 2 桁にそろえる', () => {
        const now = local(2026, 11, 30, 17, 0);
        const text = util.formatRankingTimeText({ id: 1, channelId: 1, startAt: local(2026, 11, 30, 9, 5), endAt: local(2026, 11, 30, 9, 35) }, now);
        assert.equal(text, '今日 09:05〜09:35');
    });

    it('トル数バーは一覧内の最大値を基準にし、未取得や最大 0 では出さない', () => {
        assert.equal(util.resolveToruBarRatio(50, 100), 0.5);
        assert.equal(util.resolveToruBarRatio(100, 100), 1);
        assert.equal(util.resolveToruBarRatio(0, 100), 0);
        assert.equal(util.resolveToruBarRatio(null, 100), null);
        assert.equal(util.resolveToruBarRatio(5, 0), null);
    });

    it('一覧内の最大トル数は未取得を除いて求める', () => {
        assert.equal(util.maxToruCount([{ program: { id: 1, channelId: 1, startAt: 0, endAt: 1 }, toru: { count: 30 } }, { program: { id: 2, channelId: 1, startAt: 0, endAt: 1 }, toru: null }, { program: { id: 3, channelId: 1, startAt: 0, endAt: 1 }, toru: { count: 70 } }]), 70);
        assert.equal(util.maxToruCount([]), 0);
    });

    it('放送中の進捗は経過割合 (0〜100) で、放送中でなければ null', () => {
        const program = { id: 1, channelId: 1, startAt: 1000, endAt: 3000 };
        assert.equal(util.resolveProgramProgressPercent(program, 1000), 0);
        assert.equal(util.resolveProgramProgressPercent(program, 2000), 50);
        assert.equal(util.resolveProgramProgressPercent(program, 2999), 99.95);
        assert.equal(util.resolveProgramProgressPercent(program, 3000), null);
        assert.equal(util.resolveProgramProgressPercent(program, 500), null);
        assert.equal(util.resolveProgramProgressPercent({ id: 2, channelId: 1, startAt: 5, endAt: 5 }, 5), null);
    });
});
