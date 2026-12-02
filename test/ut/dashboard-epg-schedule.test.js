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

const flagsUtil = import(pathToFileURL(path.join(ROOT, 'client/src/components/dashboard/widgets/widgetScheduleFlags.ts')).href);

test('放送予定のタブ区分は NW1〜NW40 を地上波 (GR) にまとめ、未知の放送波は null にする', async () => {
    const { getBroadcastWaveGroup, BROADCAST_WAVE_TAB_ORDER, BROADCAST_WAVE_LABELS } = await flagsUtil;
    assert.equal(getBroadcastWaveGroup({ channelType: 'GR' }), 'GR');
    assert.equal(getBroadcastWaveGroup({ channelType: 'NW1' }), 'GR');
    assert.equal(getBroadcastWaveGroup({ channelType: 'NW40' }), 'GR');
    assert.equal(getBroadcastWaveGroup({ channelType: 'BS4K' }), 'BS4K');
    assert.equal(getBroadcastWaveGroup({ channelType: 'CS4K' }), 'CS4K');
    assert.equal(getBroadcastWaveGroup({ channelType: 'XX' }), null);
    assert.deepEqual([...BROADCAST_WAVE_TAB_ORDER], ['GR', 'BS', 'CS', 'SKY', 'BS4K', 'CS4K']);
    for (const wave of BROADCAST_WAVE_TAB_ORDER) {
        assert.equal(typeof BROADCAST_WAVE_LABELS[wave], 'string');
    }
});


test('放送予定は同じ放送波の同じ番組 (名前・開始・終了) を 1 行にまとめ、放送波や時刻が違えばまとめない', async () => {
    const { mergeSameProgramRows } = await scheduleUtil;
    const row = (programName, startAt, endAt, wave) => ({ programName, startAt, endAt, wave, channelCount: 1 });
    const merged = mergeSameProgramRows([
        row('おはよう九州沖縄', 10, 20, 'GR'),
        row('おはよう九州沖縄', 10, 20, 'GR'),
        row('おはよう九州沖縄', 10, 20, 'GR'),
        row('おはよう九州沖縄', 10, 20, 'BS'),
        row('おはよう九州沖縄', 10, 30, 'GR'),
        row('別の番組', 15, 20, 'GR'),
    ]);
    assert.deepEqual(
        merged.map((r) => [r.programName, r.wave, r.endAt, r.channelCount]),
        [
            ['おはよう九州沖縄', 'GR', 20, 3],
            ['おはよう九州沖縄', 'BS', 20, 1],
            ['おはよう九州沖縄', 'GR', 30, 1],
            ['別の番組', 'GR', 20, 1],
        ],
    );
});
