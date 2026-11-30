'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, it } = require('node:test');
const { pathToFileURL } = require('node:url');

const utilPromise = import(pathToFileURL(path.join(__dirname, '../../client/src/components/dashboard/widgets/recentRecordingsUtil.ts')).href);

describe('最近の録画ウィジェットの絞り込み', async () => {
    const util = await utilPromise;

    it('ジャンルと局を両方絞ってから表示件数を適用する', () => {
        const records = [
            { id: 1, channelId: 10, genre1: 2, genre2: 5 },
            { id: 2, channelId: 11, genre1: 2, genre2: 3 },
            { id: 3, channelId: 10, genre1: 4, genre2: 1, genre3: 2 },
            { id: 4, channelId: 10, genre1: 2, genre2: 4 },
        ];
        const settings = { genre: 2, channelId: 10 };
        const filtered = util.filterRecentRecordings(records, settings);
        assert.deepEqual(filtered.map(record => record.id), [1, 3, 4]);
        assert.deepEqual(util.limitRecentRecordings(filtered, 2).map(record => record.id), [1, 3]);
    });

    it('全ジャンル・全局なら順序を維持し、取得済み件数をそのまま返す', () => {
        const records = [{ id: 1 }, { id: 2 }, { id: 3 }];
        assert.deepEqual(util.filterRecentRecordings(records, { genre: -1, channelId: 0 }), records);
        assert.deepEqual(util.limitRecentRecordings(records, 3), records);
    });
});
