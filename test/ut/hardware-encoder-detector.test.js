'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
require('reflect-metadata');
const HardwareEncoderDetector = require('../../dist/model/encoder/HardwareEncoderDetector').default;
const { getEncodeHardwarePreset } = require('../../dist/model/encoder/HardwareEncoderDetector');

const logger = {
    system: { info: () => {}, warn: () => {} },
};

const makeDetector = (config, responses) => {
    const calls = [];
    const executor = {
        run: async (command, args) => {
            calls.push([command, args]);
            return responses(command, args);
        },
    };
    const detector = new HardwareEncoderDetector(
        { getConfig: () => ({ ffmpeg: 'ffmpeg', ...config }) },
        { getLogger: () => logger },
        executor,
    );
    return { detector, calls };
};

const missing = () => ({ exitCode: 1, stdout: '', stderr: '' });

test('QSVEncC の実測成功だけを QSV として採用する', async () => {
    const { detector, calls } = makeDetector({}, (command, args) => {
        if (command === 'ffmpeg')
            return { exitCode: 0, stdout: ' V..... h264 h264_qsv\n V..... hevc hevc_qsv', stderr: '' };
        if (command === 'QSVEncC' && args[0] === '--check-hw')
            return { exitCode: 0, stdout: 'Hardware Device: Intel', stderr: '' };
        return missing();
    });

    const result = await detector.detect();
    assert.equal(result.selected, 'qsv');
    assert.deepEqual(result.available, ['qsv', 'software']);
    assert.equal(detector.getStreamEncoder('h264').kind, 'qsvencc');
    assert.equal(calls.filter(call => call[1][0] === '--check-hw').length, 9);
    await detector.detect();
    assert.equal(calls.filter(call => call[1][0] === '--check-hw').length, 9);
});

test('利用可能なハードウェアが無い場合は software を選ぶ', async () => {
    const { detector } = makeDetector({}, () => missing());
    const result = await detector.detect();
    assert.deepEqual(result.available, ['software']);
    assert.equal(result.selected, 'software');
    assert.equal(detector.getStreamEncoder('hevc').ffmpegCodecs, undefined);
});

test('利用できない手動指定は warning 後に software へ倒す', async () => {
    const { detector } = makeDetector({ hardwareEncoder: 'nvenc' }, () => missing());
    const result = await detector.detect();
    assert.equal(result.configured, 'nvenc');
    assert.equal(result.selected, 'software');
});

test('実際に HEVC Main10 を復号できた HW デコーダーだけを 4K HEVC に返す', async () => {
    const { detector, calls } = makeDetector({}, (_command, args) => {
        if (args[1] === '-encoders')
            return { exitCode: 0, stdout: ' V.... libx265\n V..... hevc_videotoolbox', stderr: '' };
        if (args.includes('libx265')) return { exitCode: 0, stdout: '', stderr: '' };
        if (args.includes('-hwaccel'))
            return { exitCode: args[args.indexOf('-hwaccel') + 1] === 'videotoolbox' ? 0 : 1, stdout: '', stderr: '' };
        return missing();
    });
    await detector.detect();
    assert.equal(
        detector.getHardwareDecoder({ codec: 'hevc', height: 2160, bitDepth: 10 }),
        process.platform === 'darwin' ? 'videotoolbox' : undefined,
    );
    assert.equal(detector.getHardwareDecoder({ codec: 'hevc', height: 1080, bitDepth: 10 }), undefined);
    assert.equal(detector.getHardwareDecoder({ codec: 'hevc', height: 2160, bitDepth: 8 }), undefined);
    assert.equal(
        calls.some(([, args]) => args.includes('-hwaccel') && args.includes('-f') && args.includes('null')),
        true,
    );
});

test('ffmpeg の VideoToolbox 列挙を実測結果として返す', async () => {
    const { detector, calls } = makeDetector({}, (command, args) => {
        if (command === 'ffmpeg' && args[1] === '-encoders') {
            return { exitCode: 0, stdout: ' V..... h264_videotoolbox\n V..... hevc_videotoolbox', stderr: '' };
        }
        if (args.includes('-filters')) return { exitCode: 0, stdout: ' ... zscale\n ... tonemap', stderr: '' };
        if (args.includes('h264_videotoolbox')) return { exitCode: 0, stdout: '', stderr: '' };
        return missing();
    });
    const result = await detector.detect();
    assert.ok(result.available.includes('videotoolbox'));
    assert.equal(result.encoders.find(item => item.id === 'videotoolbox').provider, 'ffmpeg');
    assert.deepEqual(result.encoders.find(item => item.id === 'videotoolbox').codecs, ['h264']);
    assert.equal(
        calls.some(([, args]) => args.includes('hevc_videotoolbox') && args.includes('-allow_sw')),
        true,
    );
});

test('ffmpeg は encoder 名が列挙されても試し変換失敗なら利用可能にしない', async () => {
    const { detector } = makeDetector({ hardwareEncoder: 'videotoolbox' }, (command, args) => {
        if (command === 'ffmpeg' && args[1] === '-encoders')
            return { exitCode: 0, stdout: ' V..... h264_videotoolbox', stderr: '' };
        if (args.includes('-filters')) return { exitCode: 0, stdout: ' ... zscale\n ... tonemap', stderr: '' };
        if (args.includes('h264_videotoolbox'))
            return { exitCode: 1, stdout: '', stderr: 'Cannot create compression session' };
        return missing();
    });
    const result = await detector.detect();
    assert.deepEqual(result.available, ['software']);
    assert.equal(result.selected, 'software');
});

test('ffmpeg QSV の試し変換は実配信と同じ scale + NV12 filter を使う', async () => {
    const { detector, calls } = makeDetector({}, (command, args) => {
        if (command === 'ffmpeg' && args[1] === '-encoders')
            return { exitCode: 0, stdout: ' V..... h264_qsv', stderr: '' };
        if (args.includes('h264_qsv')) return { exitCode: 0, stdout: '', stderr: '' };
        return missing();
    });
    await detector.detect();
    const probe = calls.find(([, args]) => args.includes('h264_qsv'))[1];
    assert.equal(probe[probe.indexOf('-vf') + 1], 'scale=160:120,format=nv12');
    assert.equal(probe.includes('-pix_fmt'), false);
});

test('録画後エンコード向け環境変数に ffmpeg / rigaya の選択結果を変換する', () => {
    assert.equal(
        getEncodeHardwarePreset(
            { kind: 'ffmpeg', codecs: ['h264'], bitDepths: [8], ffmpegCodecs: 'h264_videotoolbox' },
            'h264',
        ),
        'h264_videotoolbox',
    );
    assert.equal(
        getEncodeHardwarePreset({ kind: 'qsvencc', codecs: ['h264'], bitDepths: [8] }, 'h264'),
        'qsvencc_h264',
    );
    assert.equal(getEncodeHardwarePreset({ kind: 'nvencc', codecs: ['hevc'], bitDepths: [8] }, 'hevc'), 'nvencc_hevc');
    assert.equal(getEncodeHardwarePreset({ kind: 'ffmpeg', codecs: ['h264'], bitDepths: [8] }, 'h264'), '');
});

const HardwareEncoderProcessExecutor = require('../../dist/model/encoder/HardwareEncoderProcessExecutor').default;

const makeCapturingDetector = (config, responses) => {
    const calls = [];
    const warns = [];
    const infos = [];
    const executor = {
        run: async (command, args, timeoutMs) => {
            calls.push({ command, args, timeoutMs });
            return responses(command, args, calls.filter(call => call.command === command).length);
        },
    };
    const capturingLogger = {
        system: { info: message => infos.push(message), warn: message => warns.push(message) },
    };
    const detector = new HardwareEncoderDetector(
        { getConfig: () => ({ ffmpeg: 'ffmpeg', ...config }) },
        { getLogger: () => capturingLogger },
        executor,
    );
    return { detector, calls, warns, infos };
};

const timedOut = () => ({ exitCode: null, stdout: '', stderr: '', timedOut: true });
const probeWarns = warns => warns.filter(message => /hardware encoder probe/u.test(message));
const checkHwCalls = calls => calls.filter(call => call.command === 'QSVEncC' && call.args[0] === '--check-hw');

test('QSVEncC の --check-hw が時間切れでも 1 回再試行して成功すれば QSV を採用する', async () => {
    const { detector, calls, warns } = makeCapturingDetector({ qsvencc: 'QSVEncC' }, (command, args, attempt) => {
        if (command === 'QSVEncC' && args[0] === '--check-hw') {
            return attempt === 1 ? timedOut() : { exitCode: 0, stdout: 'Hardware Device: Intel', stderr: '' };
        }
        return missing();
    });

    const result = await detector.detect();
    assert.equal(result.selected, 'qsv');
    assert.equal(checkHwCalls(calls).length, 2);
    assert.ok(checkHwCalls(calls).every(call => call.timeoutMs === 15000));
    assert.equal(probeWarns(warns).length, 1);
    assert.match(probeWarns(warns)[0], /timed out after 15000ms/u);
});

test('QSVEncC の --check-hw が 2 回とも時間切れなら使えないと扱い、要約に timeout を残す', async () => {
    const { detector, calls, warns, infos } = makeCapturingDetector({ qsvencc: 'QSVEncC' }, (command, args) => {
        if (command === 'QSVEncC' && args[0] === '--check-hw') return timedOut();
        return missing();
    });

    const result = await detector.detect();
    assert.equal(result.selected, 'software');
    assert.deepEqual(result.available, ['software']);
    assert.equal(checkHwCalls(calls).length, 2);
    assert.equal(probeWarns(warns).length, 2);
    assert.match(probeWarns(warns)[1], /timed out again/u);
    assert.equal(infos.length, 1);
    assert.match(infos[0], /qsv-rigaya=QSVEncC:timeout/u);
});

test('QSVEncC が起動できない (spawnFailed) 場合は待ちも再試行もしない', async () => {
    const { detector, calls, warns } = makeCapturingDetector({ qsvencc: 'QSVEncC' }, (command, args) => {
        if (command === 'QSVEncC' && args[0] === '--check-hw')
            return { exitCode: null, stdout: '', stderr: '', spawnFailed: true };
        return missing();
    });

    const result = await detector.detect();
    assert.equal(result.selected, 'software');
    assert.equal(checkHwCalls(calls).length, 1);
    assert.equal(probeWarns(warns).length, 0);
});

test('ffmpeg の QSV 試しエンコードは時間切れなら 1 回再試行し、制限時間 15000ms を指定する', async () => {
    let probeAttempts = 0;
    const { detector, calls, warns } = makeCapturingDetector({}, (command, args) => {
        if (command === 'ffmpeg' && args[1] === '-encoders')
            return { exitCode: 0, stdout: ' V..... h264_qsv', stderr: '' };
        if (args.includes('h264_qsv')) {
            probeAttempts += 1;
            return probeAttempts === 1 ? timedOut() : { exitCode: 0, stdout: '', stderr: '' };
        }
        return missing();
    });

    const result = await detector.detect();
    assert.equal(result.selected, 'qsv');
    const probes = calls.filter(call => call.args.includes('h264_qsv'));
    assert.equal(probes.length, 2);
    assert.ok(probes.every(call => call.timeoutMs === 15000));
    assert.equal(probeWarns(warns).length, 1);
});

test('実プロセス executor は制限時間超過を timedOut、起動不可を spawnFailed で返す', async () => {
    const executor = new HardwareEncoderProcessExecutor();
    const slow = await executor.run(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], 200);
    assert.equal(slow.exitCode, null);
    assert.equal(slow.timedOut, true);
    assert.notEqual(slow.spawnFailed, true);

    const missingCommand = await executor.run('epgstation-no-such-command-xyz', ['--check-hw'], 5000);
    assert.equal(missingCommand.exitCode, null);
    assert.equal(missingCommand.spawnFailed, true);
    assert.notEqual(missingCommand.timedOut, true);
});
