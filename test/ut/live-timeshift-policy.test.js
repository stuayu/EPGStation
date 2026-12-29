'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const Configuration = require('../../dist/model/Configuration').default;
const LiveTimeshiftPolicy = require('../../dist/model/service/stream/util/LiveTimeshiftPolicy').default;
const HLSMemoryStoreModel = require('../../dist/model/service/stream/util/HLSMemoryStoreModel').default;
const LiveHLSStreamModel = require('../../dist/model/service/stream/LiveHLSStreamModel').default;
const DiskSpaceUtil = require('../../dist/util/DiskSpaceUtil').default;
const { belongsToHlsStream } = require('../../dist/model/service/stream/util/HLSFileOwnership');

const logger = {
    getLogger: () => ({
        stream: { info() {}, error() {}, warn() {}, debug() {} },
        system: { info() {}, error() {}, warn() {}, debug() {} },
    }),
};

const generatedHlsCommand =
    '%FFMPEG% -i pipe:0 -sn -threads 0 -map 0 -c:a aac -c:v libx264 -g 15 ' +
    '-movflags empty_moov+default_base_moof+frag_keyframe -y -f mp4 pipe:1';

function makeStreamModel(minutes) {
    const model = Object.create(LiveHLSStreamModel.prototype);
    model.config = { liveTimeshiftMinutes: minutes, streamFilePath: '/tmp/test-streamfiles' };
    model.processOption = { cmd: generatedHlsCommand, audioOnly: undefined };
    model.liveTimeshiftEnabled = false;
    model.liveTimeshiftCommand = null;
    model.log = logger.getLogger();
    model.checkStreamDir = async () => {};
    return model;
}

test('ライブ HLS 巻き戻しの設定値は 0〜30 分へ安全に正規化する', () => {
    assert.equal(LiveTimeshiftPolicy.resolveMinutes(undefined), 0);
    assert.equal(LiveTimeshiftPolicy.resolveMinutes(0), 0);
    assert.equal(LiveTimeshiftPolicy.resolveMinutes(-1), 0);
    assert.equal(LiveTimeshiftPolicy.resolveMinutes(10.9), 10);
    assert.equal(LiveTimeshiftPolicy.resolveMinutes(31), 30);
    assert.equal(LiveTimeshiftPolicy.resolveMinutes(Number.NaN), 0);
});

test('設定 0 は ffmpeg command を変更せず、通常の保持窓へ戻す', () => {
    assert.equal(Configuration.DEFAULT_VALUE.liveTimeshiftMinutes, 0);
    assert.equal(LiveTimeshiftPolicy.buildDiskCommand(generatedHlsCommand, 0), null);
    assert.equal(LiveTimeshiftPolicy.buildDiskCommand(generatedHlsCommand, undefined), null);

    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'live');
    store.setInit(1, Buffer.from('init'));
    for (let index = 0; index < 2; index++) {
        store.addPart(1, Buffer.from(`p${index}-0`), 0.5, true);
        store.addPart(1, Buffer.from(`p${index}-1`), 0.5, false);
        store.addSegment(1, Buffer.from(`segment${index}`), 1);
    }
    const playlist = store.getPlaylist(1);
    assert.match(playlist, /#EXT-X-SERVER-CONTROL/u);
    assert.match(playlist, /#EXT-X-PART-INF/u);
    assert.match(playlist, /#EXT-X-PRELOAD-HINT/u);
    assert.doesNotMatch(playlist, /#EXT-X-PLAYLIST-TYPE:EVENT/u);
});

test('設定 0 は disk capacity probe を呼ばず、実セッションも LL-HLS のままにする', async () => {
    const model = makeStreamModel(0);
    const old = DiskSpaceUtil.getAvailable;
    let probes = 0;
    DiskSpaceUtil.getAvailable = async () => {
        probes++;
        return LiveTimeshiftPolicy.MIN_FREE_BYTES;
    };
    try {
        await model.prepareLiveTimeshift();
        assert.equal(probes, 0);
        assert.equal(model.isLiveTimeshiftEnabled(), false);
        assert.equal(model.liveTimeshiftCommand, null);
    } finally {
        DiskSpaceUtil.getAvailable = old;
    }
});

test('ネイティブ再生の opt-out は容量確認せず通常 HLS へ戻す', async () => {
    const model = makeStreamModel(10);
    model.processOption.disableLiveTimeshift = true;
    const old = DiskSpaceUtil.getAvailable;
    let probes = 0;
    DiskSpaceUtil.getAvailable = async () => {
        probes++;
        return LiveTimeshiftPolicy.MIN_FREE_BYTES;
    };
    try {
        await model.prepareLiveTimeshift();
        assert.equal(probes, 0);
        assert.equal(model.isLiveTimeshiftEnabled(), false);
    } finally {
        DiskSpaceUtil.getAvailable = old;
    }
});

test('容量不足や statfs 失敗は通常 command へ戻し、十分なら disk mode を返す', async () => {
    const old = DiskSpaceUtil.getAvailable;
    try {
        const lowSpace = makeStreamModel(5);
        DiskSpaceUtil.getAvailable = async () => LiveTimeshiftPolicy.MIN_FREE_BYTES - 1;
        await lowSpace.prepareLiveTimeshift();
        assert.equal(lowSpace.isLiveTimeshiftEnabled(), false);
        assert.equal(lowSpace.liveTimeshiftCommand, null);

        const unavailable = makeStreamModel(5);
        DiskSpaceUtil.getAvailable = async () => null;
        await unavailable.prepareLiveTimeshift();
        assert.equal(unavailable.isLiveTimeshiftEnabled(), false);

        const enoughSpace = makeStreamModel(5);
        DiskSpaceUtil.getAvailable = async () => LiveTimeshiftPolicy.MIN_FREE_BYTES;
        await enoughSpace.prepareLiveTimeshift();
        assert.equal(enoughSpace.isLiveTimeshiftEnabled(), true);
        assert.match(enoughSpace.liveTimeshiftCommand, /-hls_list_size 100/u);
    } finally {
        DiskSpaceUtil.getAvailable = old;
    }
});

test('容量確認の例外も通常 command へ戻す', async () => {
    const model = makeStreamModel(5);
    model.checkStreamDir = async () => {
        throw new Error('statfs path unavailable');
    };
    await model.prepareLiveTimeshift();
    assert.equal(model.isLiveTimeshiftEnabled(), false);
    assert.equal(model.liveTimeshiftCommand, null);
});

test('自動生成 HLS は保持時間から有限の 3 秒 fMP4 セグメント数を作る', () => {
    const command = LiveTimeshiftPolicy.buildDiskCommand(generatedHlsCommand, 10);
    assert.ok(command);
    assert.match(command, /-hls_time 3 -hls_list_size 200/u);
    assert.match(command, /-hls_segment_type fmp4/u);
    assert.match(command, /-hls_fmp4_init_filename "stream%streamNum%-init\.mp4"/u);
    assert.match(command, /-hls_flags delete_segments\+temp_file/u);
    assert.match(command, /-hls_segment_filename "%streamFileDir%\/stream%streamNum%-%09d\.m4s"/u);
    assert.match(command, /%OUTPUT%$/u);
    assert.doesNotMatch(command, /-movflags .*pipe:1$/u);
});

test('HEVC 自動 profile は hvc1 と fMP4 を保持し、Safari の HLS 再生形式を変えない', () => {
    const hevcCommand = generatedHlsCommand
        .replace('libx264', 'libx265')
        .replace(' -movflags', ' -tag:v hvc1 -movflags');
    const command = LiveTimeshiftPolicy.buildDiskCommand(hevcCommand, 10);
    assert.ok(command);
    assert.match(command, /libx265/u);
    assert.match(command, /-tag:v hvc1/u);
    assert.match(command, /-hls_segment_type fmp4/u);
    assert.match(command, /\.m4s"/u);
    assert.doesNotMatch(command, /\.ts"/u);
});

test('手書き disk HLS は既存のセグメント秒数を使って上限を広げる', () => {
    const command =
        '%FFMPEG% -i pipe:0 -f hls -hls_time 4 -hls_list_size 17 ' +
        '-hls_segment_filename "%streamFileDir%/stream%streamNum%-%09d.ts" %OUTPUT%';
    const result = LiveTimeshiftPolicy.buildDiskCommand(command, 10);
    assert.ok(result);
    assert.match(result, /-hls_time 4 -hls_list_size 150/u);
    assert.match(result, /-hls_flags delete_segments\+temp_file/u);
});

test('手書き disk HLS の既存フラグを維持して delete_segments を加える', () => {
    const command =
        '%FFMPEG% -i pipe:0 -f hls -hls_time 2 -hls_list_size 17 -hls_flags independent_segments ' +
        '-hls_segment_filename "%streamFileDir%/stream%streamNum%-%09d.ts" %OUTPUT%';
    const result = LiveTimeshiftPolicy.buildDiskCommand(command, 3);
    assert.ok(result);
    assert.match(result, /-hls_list_size 90/u);
    assert.match(result, /-hls_flags independent_segments\+delete_segments\+temp_file/u);
});

test('manual disk HLS の list size が無い場合は変更しない', () => {
    const command = '%FFMPEG% -f hls -hls_segment_filename %streamFileDir%/stream%streamNum%-%09d.ts %OUTPUT%';
    assert.equal(LiveTimeshiftPolicy.buildDiskCommand(command, 3), null);
    assert.equal(
        LiveTimeshiftPolicy.buildDiskCommand(
            '%FFMPEG% -f hls -hls_playlist_type event -hls_list_size 0 -hls_segment_filename %streamFileDir%/x %OUTPUT%',
            3,
        ),
        null,
    );
    assert.equal(
        LiveTimeshiftPolicy.buildDiskCommand(
            '%FFMPEG% -f hls -hls_flags single_file -hls_list_size 0 -hls_segment_filename %streamFileDir%/x %OUTPUT%',
            3,
        ),
        null,
    );
    assert.equal(
        LiveTimeshiftPolicy.buildDiskCommand(
            '%FFMPEG% -c:v libx265 -f hls -hls_time 3 -hls_list_size 2 -hls_segment_filename %streamFileDir%/x %OUTPUT%',
            3,
        ),
        null,
    );
});

test('custom in-memory command は形式を推測して書き換えない', () => {
    assert.equal(LiveTimeshiftPolicy.buildDiskCommand('%FFMPEG% -f mp4 pipe:1', 10), null);
});

test('空き容量が 5 GiB 以上のときだけディスク巻き戻しを選ぶ', () => {
    const floor = LiveTimeshiftPolicy.MIN_FREE_BYTES;
    assert.equal(LiveTimeshiftPolicy.hasEnoughFreeSpace(10, floor), true);
    assert.equal(LiveTimeshiftPolicy.hasEnoughFreeSpace(10, floor - 1), false);
    assert.equal(LiveTimeshiftPolicy.hasEnoughFreeSpace(10, null), false);
    assert.equal(LiveTimeshiftPolicy.hasEnoughFreeSpace(0, floor), false);
    assert.equal(LiveTimeshiftPolicy.hasEnoughFreeSpace(10, Number.NaN), false);
});

test('セグメント時間が不正な場合は有限 list size を作らない', () => {
    assert.equal(LiveTimeshiftPolicy.listSize(10, 0), 0);
    assert.equal(LiveTimeshiftPolicy.listSize(10, Number.NaN), 0);
    assert.equal(LiveTimeshiftPolicy.listSize(0, 3), 0);
    assert.equal(LiveTimeshiftPolicy.listSize(10), 200);
});

test('POSIX と Windows のパス置換後も segment filename を 1 引数として引用する', () => {
    const command = LiveTimeshiftPolicy.buildDiskCommand(generatedHlsCommand, 1);
    assert.ok(command);
    for (const directory of [
        '/tmp/EPG Station/streamfiles',
        '/Volumes/KIOXIA/EPG Station/streamfiles',
        'C:\\EPG Station\\streamfiles',
    ]) {
        const substituted = command.replace('%streamFileDir%', directory).replaceAll('%streamNum%', '42');
        assert.ok(substituted.includes('-hls_fmp4_init_filename "stream42-init.mp4"'));
        assert.ok(substituted.includes(`-hls_segment_filename "${directory}/stream42-%09d.m4s"`));
        assert.equal(belongsToHlsStream('stream42-000000007.ts', 42), true);
        assert.equal(belongsToHlsStream('stream420-000000007.ts', 42), false);
    }
});
