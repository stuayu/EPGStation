'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

const ROOT = path.join(__dirname, '../..');
const scheduleUtil = import(pathToFileURL(path.join(ROOT, 'client/src/model/channels/ProgramScheduleUtil.ts')).href);
const serviceUtil = import(pathToFileURL(path.join(ROOT, 'client/src/model/channels/ChannelServiceUtil.ts')).href);

test('放送予定は現在時刻より後、表示期間の終端より前に始まる番組だけを選ぶ', async () => {
    const { isUpcomingProgramInRange } = await scheduleUtil;
    const now = 1_800_000_000_000;
    const endAt = now + 60 * 60 * 1000;

    assert.equal(isUpcomingProgramInRange({ startAt: now - 1, endAt: now + 1 }, now, endAt), false);
    assert.equal(isUpcomingProgramInRange({ startAt: now, endAt: now + 1 }, now, endAt), false);
    assert.equal(isUpcomingProgramInRange({ startAt: now + 1, endAt: now + 2 }, now, endAt), true);
    assert.equal(isUpcomingProgramInRange({ startAt: endAt - 1, endAt: endAt }, now, endAt), true);
    assert.equal(isUpcomingProgramInRange({ startAt: endAt, endAt: endAt + 1 }, now, endAt), false);
    assert.equal(isUpcomingProgramInRange({ startAt: now + 1, endAt: now }, now, endAt), false);
});

test('映像・音声サービスを優先し、番組名のニュースや通販を誤って除外しない', async () => {
    const { default: ChannelServiceUtil } = await serviceUtil;
    assert.equal(ChannelServiceUtil.isAudioVideoService(0x01), true);
    assert.equal(ChannelServiceUtil.isAudioVideoService(0x02), true);
    assert.equal(ChannelServiceUtil.isAudioVideoService(0xc0), false);
    assert.equal(ChannelServiceUtil.isAudioVideoService(undefined), true);
});

test('明示的な試験・休止・案内表示だけを除外し、通常タイトルを残す', async () => {
    const { isNonProgramTitle } = await scheduleUtil;
    for (const name of ['放送休止', '放送休止中', '試験放送', '試験電波発射中', '番組案内', '放送案内']) {
        assert.equal(isNonProgramTitle(name), true, name);
    }
    for (const name of ['ニュースで放送休止を特集', 'テレビショッピング', '特別番組の案内']) {
        assert.equal(isNonProgramTitle(name), false, name);
    }
});
