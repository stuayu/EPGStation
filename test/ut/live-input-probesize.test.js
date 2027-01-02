'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const LiveStreamBaseModel = require('../../dist/model/service/stream/base/LiveStreamBaseModel').default;
const { raiseHevcLiveInputProbesize } = require('../../dist/util/UhdStreamUtil');

const hevc = { codec: 'hevc', sourceClass: 'bs4k', scan: 'progressive', hdr: 'hlg', confidence: 'medium' };
const mpeg2 = {
    codec: 'mpeg2',
    sourceClass: 'legacy-broadcast',
    scan: 'interlaced',
    hdr: 'sdr',
    confidence: 'medium',
};
const rigaya = size =>
    `QSVEncC64.exe --input-analyze 1 --input-probesize ${size} --input-format mpegts -i - -o - | ` +
    'ffmpeg -probesize 500000 -i pipe:0 -f mpegts pipe:1';

test('HEVC 放送波だけ rigaya の --input-probesize を 8000000 以上にする', () => {
    assert.equal(raiseHevcLiveInputProbesize(rigaya(2000000), hevc), rigaya(8000000));
    assert.equal(raiseHevcLiveInputProbesize(rigaya(32000000), hevc), rigaya(32000000));
    assert.equal(raiseHevcLiveInputProbesize(rigaya(2000000), mpeg2), rigaya(2000000));
    assert.equal(raiseHevcLiveInputProbesize(rigaya(2000000), undefined), rigaya(2000000));
});

test('rigaya 以外、ffmpeg の -probesize、単位付きの指定は変えない', () => {
    for (const cmd of [
        'ffmpeg -probesize 500000 -i pipe:0 -f mpegts pipe:1',
        'other --input-probesize 2000000 -i -',
        'NVEncC --input-probesize 32M -i -',
    ]) {
        assert.equal(raiseHevcLiveInputProbesize(cmd, hevc), cmd);
    }
});

const createCommand = async (streamType, container, cmd, source) => {
    const live = Object.create(LiveStreamBaseModel.prototype);
    Object.assign(live, {
        config: { ffmpeg: 'ffmpeg', streamFilePath: 'stream' },
        log: { stream: { info() {}, warn() {}, error() {}, debug() {} } },
        processOption: { channelId: 1, container, cmd, audioStreamCount: 1 },
        liveTimeshiftCommand: null,
        sourceAnalyzer: { analyzeLiveChannel: async () => source },
        hardwareEncoderDetector: undefined,
        getStreamType: () => streamType,
    });
    return (await live.createProcessOption(0)).cmd;
};

test('全ライブコンテナの手書き cmd に実行時の引き上げが効き、地デジは変わらない', async () => {
    for (const [streamType, container] of [
        ['LiveStream', 'm2ts'],
        ['LiveStream', 'm2tsll'],
        ['LiveStream', 'mp4'],
        ['LiveStream', 'webm'],
        ['LiveHLS', 'hls'],
    ]) {
        const bs = await createCommand(streamType, container, rigaya(2000000), hevc);
        assert.match(bs, /--input-probesize 8000000 /u, container);
        assert.match(bs, / -probesize 500000 /u, container);
        const gr = await createCommand(streamType, container, rigaya(2000000), mpeg2);
        assert.match(gr, /--input-probesize 2000000 /u, container);
    }
});
