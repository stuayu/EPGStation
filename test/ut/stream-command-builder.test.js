'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
require('reflect-metadata');
const LiveCommandBuilder = require('../../dist/model/stream/builder/LiveCommandBuilder').default;
const RecordedCommandBuilder = require('../../dist/model/stream/builder/RecordedCommandBuilder').default;
const { getVideoCorrectionFilter } = require('../../dist/util/VideoCorrectionUtil');

const encoder = (kind, bitDepths = [8, 10], hdr = true) => ({
    kind,
    codecs: ['h264', 'hevc'],
    bitDepths,
    hdr,
});

const bs4k = {
    transport: 'mpegts',
    codec: 'hevc',
    width: 3840,
    height: 2160,
    bitDepth: 10,
    scan: 'progressive',
    frameRate: 59.94,
    fieldOrder: 'unknown',
    colorPrimaries: 'bt2020',
    transfer: 'hlg',
    hdr: 'hlg',
    sourceClass: 'bs4k',
    confidence: 'high',
};

const terrestrial1080i = {
    codec: 'mpeg2',
    width: 1920,
    height: 1080,
    bitDepth: 8,
    scan: 'interlaced',
    frameRate: 29.97,
    fieldOrder: 'tff',
    hdr: 'sdr',
    sourceClass: 'legacy-broadcast',
    confidence: 'high',
};

const preset = output => ({ id: 'test', name: 'test', useFor: 'both', quality: 'high', builtin: false, output });

test('BS4K progressive source never receives interlace or legacy 29.97 options', () => {
    const cmd = new RecordedCommandBuilder().build(
        bs4k,
        preset({ codec: 'hevc', resolution: '2160p', bitDepth: 10, frameRate: 'source', hdrMode: 'preserve' }),
        [encoder('nvencc')],
    );
    assert.doesNotMatch(cmd, /--interlace|--vpp-deinterlace|--vpp-yadif|yadif|30000\/1001/);
});

test('4K Main10 HEVC の ffmpeg 経路は検出済み HW デコーダーを入力前に指定する', () => {
    const detector = { getStreamEncoder: () => encoder('ffmpeg'), getHardwareDecoder: () => 'videotoolbox' };
    const cmd = new RecordedCommandBuilder(detector).build(
        bs4k,
        preset({ codec: 'h264', resolution: '1080p', bitDepth: 8 }),
    );
    assert.match(cmd, /-hwaccel videotoolbox -i %INPUT%/u);
    const live = new LiveCommandBuilder(detector).build(bs4k, preset({ codec: 'h264', resolution: '1080p', bitDepth: 8 }));
    assert.match(live, /-hwaccel videotoolbox\s+-f mpegts/u);
});

test('field_order unknown の progressive HEVC 59.94fps は配信 cmd に yadif を入れない', () => {
    const source = { ...bs4k, scan: 'unknown', fieldOrder: 'unknown', frameRate: 59.94005994 };
    const cmd = new RecordedCommandBuilder().build(
        source,
        preset({ codec: 'h264', resolution: '720p', bitDepth: 8, frameRate: '30p', hdrMode: 'sdr' }),
        [encoder('ffmpeg', [8], false)],
    );
    assert.doesNotMatch(cmd, /yadif/u);
});

test('BS4K HDR preserve keeps Main10, 10-bit and HLG BT.2020 metadata', () => {
    const cmd = new LiveCommandBuilder().build(
        bs4k,
        preset({ codec: 'hevc', resolution: '2160p', bitDepth: 10, frameRate: 'source', hdrMode: 'preserve' }),
        [encoder('nvencc')],
    );
    assert.match(cmd, /main10/);
    assert.match(cmd, /output-depth 10/);
    assert.match(cmd, /bt2020/);
    assert.match(cmd, /arib-std-b67/);
});

test('BS4K HLG uses BT.2020 SDR-compatible conversion to 8-bit BT.709', () => {
    const cmd = new LiveCommandBuilder().build(
        bs4k,
        preset({ codec: 'h264', resolution: '1080p', bitDepth: 8, frameRate: 'source', hdrMode: 'tone-map' }),
        [encoder('ffmpeg', [8], false)],
    );
    assert.match(cmd, /scale=-2:1080,colorspace=all=bt709:iall=bt2020/);
    assert.match(cmd, /format=yuv420p/);
    assert.match(cmd, /-color_primaries bt709 -color_trc bt709 -colorspace bt709/);
});

test('BT.2020 SDR also converts to BT.709 for 8-bit SDR output', () => {
    const bt2020Sdr = { ...bs4k, transfer: 'bt709', transferName: 'bt2020-10', hdr: 'sdr' };
    const cmd = new LiveCommandBuilder().build(
        bt2020Sdr,
        preset({ codec: 'h264', resolution: '1080p', bitDepth: 8, frameRate: 'source', hdrMode: 'sdr' }),
        [encoder('ffmpeg', [8], false)],
    );
    assert.match(cmd, /colorspace=all=bt709:iall=bt2020:itrc=bt2020-10/);
    assert.match(cmd, /-color_primaries bt709 -color_trc bt709 -colorspace bt709/);
});

test('BT.2020 SDR stays unconverted for 10-bit output and HDR preserve', () => {
    const bt2020Sdr = { ...bs4k, transfer: 'bt709', transferName: 'bt2020-10', hdr: 'sdr' };
    const tenBitCmd = new LiveCommandBuilder().build(
        bt2020Sdr,
        preset({ codec: 'hevc', resolution: '1080p', bitDepth: 10, frameRate: 'source', hdrMode: 'sdr' }),
        [encoder('ffmpeg', [10], false)],
    );
    assert.doesNotMatch(tenBitCmd, /colorspace=|zscale=|-color_primaries bt709/);

    const preserveCmd = new LiveCommandBuilder().build(
        bt2020Sdr,
        preset({ codec: 'hevc', resolution: '1080p', bitDepth: 8, frameRate: 'source', hdrMode: 'preserve' }),
        [encoder('ffmpeg', [8], true)],
    );
    assert.doesNotMatch(preserveCmd, /colorspace=|zscale=|-color_primaries bt709/);
});

test('BS4K preserve does not add tone mapping', () => {
    const cmd = new LiveCommandBuilder().build(
        bs4k,
        preset({ codec: 'hevc', resolution: '2160p', bitDepth: 10, hdrMode: 'preserve' }),
        [encoder('ffmpeg')],
    );
    assert.doesNotMatch(cmd, /zscale|tonemap|hdr2sdr/);
});

test('SDR source with tone-map does not add tone mapping', () => {
    const cmd = new LiveCommandBuilder().build(
        terrestrial1080i,
        preset({ codec: 'h264', resolution: '1080p', bitDepth: 8, hdrMode: 'tone-map' }),
        [encoder('ffmpeg', [8], false)],
    );
    assert.doesNotMatch(cmd, /zscale|tonemap|hdr2sdr/);
});

test('映像補正オフは補正フィルタを付けない', () => {
    assert.equal(getVideoCorrectionFilter(terrestrial1080i, 'off', { hdrMode: 'sdr' }), null);
});

test('映像補正autoはネイティブHDRを無条件に明るくしない', () => {
    assert.equal(getVideoCorrectionFilter(bs4k, 'auto', { hdrMode: 'preserve', clientHdr: true }), null);
});

test('1080i terrestrial source receives tff normal deinterlace', () => {
    const cmd = new LiveCommandBuilder().build(
        terrestrial1080i,
        preset({ codec: 'h264', resolution: '1080p', bitDepth: 8, frameRate: '30p', hdrMode: 'sdr' }),
        [encoder('nvencc', [8], false)],
    );
    assert.match(cmd, /--interlace tff/);
    assert.match(cmd, /--vpp-deinterlace normal/);
});

test('1080i 60p output uses bob and passes 60000/1001 for recorded file input', () => {
    const cmd = new RecordedCommandBuilder().build(
        terrestrial1080i,
        preset({
            codec: 'h264',
            resolution: '1080p',
            bitDepth: 8,
            frameRate: '60p',
            deinterlace: '60p',
            hdrMode: 'sdr',
        }),
        [encoder('qsvencc', [8], false)],
    );
    assert.match(cmd, /--vpp-deinterlace bob/);
    assert.match(cmd, /--fps 60000\/1001/);
});

test('Main10 requirement does not silently select an 8-bit-only encoder', () => {
    assert.throws(
        () =>
            new LiveCommandBuilder().build(
                bs4k,
                preset({ codec: 'hevc', resolution: '2160p', bitDepth: 10, hdrMode: 'preserve' }),
                [encoder('nvencc', [8], false)],
            ),
        /No available encoder/,
    );
});

// ---- 音声トラック切り替え用プレースホルダ ----
// 生成コマンドに -dual_mono_mode を直接書くと副音声を選べなくなるため、
// AudioTrackUtil が展開できる形 (%DUALMONOMODE% / %AUDIOMAP% / %AUDIOFILTER%) で埋め込む

test('ライブの生成コマンドは音声トラックのプレースホルダを持つ', () => {
    const cmd = new LiveCommandBuilder().build(terrestrial1080i, { output: { codec: 'h264' } }, [encoder('ffmpeg')]);

    assert.match(cmd, /-flags low_delay/u);
    assert.match(cmd, /-probesize 500000/u);
    assert.ok(cmd.indexOf('-probesize 500000') < cmd.indexOf('-i pipe:0'));
    assert.doesNotMatch(cmd, /-fflags nobuffer/u);
    assert.match(cmd, /%DUALMONOMODE%/u);
    assert.match(cmd, /%AUDIOMAP%/u);
    assert.match(cmd, /%AUDIOFILTER%/u);
    assert.match(cmd, /-c:a aac/u);
    assert.doesNotMatch(cmd, /-dual_mono_mode (main|sub)/u);
});

test('検出器だけを渡した場合は ffmpeg QSV を使う', () => {
    const detector = {
        getStreamEncoder: () => ({ kind: 'ffmpeg', codecs: ['h264'], bitDepths: [8], ffmpegCodecs: 'h264_qsv' }),
    };
    const cmd = new LiveCommandBuilder(detector).build(terrestrial1080i, preset({ codec: 'h264' }));
    assert.match(cmd, /-c:v h264_qsv/u);
});

test('ライブの無変換配信も副音声を選べる', () => {
    const cmd = new LiveCommandBuilder().build(terrestrial1080i, { output: { codec: 'copy' } }, [encoder('ffmpeg')]);

    assert.match(cmd, /%DUALMONOMODE%/u);
    assert.doesNotMatch(cmd, /-dual_mono_mode (main|sub)/u);
});

test('ライブは字幕・データ放送をそのまま通す', () => {
    const cmd = new LiveCommandBuilder().build(terrestrial1080i, { output: { codec: 'h264' } }, [encoder('ffmpeg')]);

    assert.match(cmd, /-c:s copy/u);
    assert.match(cmd, /-c:d copy/u);
});

test('rigaya 系のライブ配信は音声をコピーして後段の ffmpeg で aac 化する', () => {
    const cmd = new LiveCommandBuilder().build(terrestrial1080i, { output: { codec: 'h264' } }, [encoder('qsvencc')]);

    assert.match(cmd, /--audio-copy/u);
    assert.match(cmd, /\| %FFMPEG%/u);
    assert.match(cmd, /-c:a aac/u);
});

test('rigaya 系のライブ入力の自動生成値は起動を遅らせない probesize 2000000', () => {
    const cmd = new LiveCommandBuilder().build(terrestrial1080i, { output: { codec: 'h264' } }, [encoder('qsvencc')]);

    assert.match(cmd, /--input-analyze 1 --input-probesize 2000000 --input-format mpegts -i - -c h264 /u);
});

test('録画済みの生成コマンドも音声トラックのプレースホルダを持つ', () => {
    const cmd = new RecordedCommandBuilder().build(terrestrial1080i, { output: { codec: 'h264' } }, [
        encoder('ffmpeg'),
    ]);

    assert.match(cmd, /%DUALMONOMODE%/u);
    assert.match(cmd, /%AUDIOMAP%/u);
    assert.match(cmd, /%AUDIOFILTER%/u);
    assert.doesNotMatch(cmd, /-dual_mono_mode (main|sub)/u);
});

test('音声ビットレートはプリセットの指定に従う', () => {
    const cmd = new LiveCommandBuilder().build(terrestrial1080i, { output: { codec: 'h264', audioBitrate: 128 } }, [
        encoder('ffmpeg'),
    ]);

    assert.match(cmd, /-b:a 128k/u);
});
