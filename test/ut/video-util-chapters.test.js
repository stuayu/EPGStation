'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ChapterFileUtil = require('../../dist/util/ChapterFileUtil').default;
const CmDetectionManageModel = require('../../dist/model/operator/cmDetection/CmDetectionManageModel').default;

const VideoUtil = require('../../dist/model/api/video/VideoUtil').default;

// ffprobe の出力からチャプター・音声トラックを組み立てる処理を検証する。
// 実際に ffprobe を起動する代わりに、child_process.execFile を差し替えて出力を注入する。

const cp = require('node:child_process');

/**
 * execFile を差し替えて任意の JSON を ffprobe の出力として返す
 * @param responder: (args) => string | Error 引数に応じた stdout (Error なら失敗させる)
 * @param fn: () => Promise<void>
 */
async function withStubbedFfprobe(responder, fn) {
    const original = cp.execFile;
    cp.execFile = (file, args, options, callback) => {
        // options を省略した呼び出しにも対応する
        const cb = typeof options === 'function' ? options : callback;
        const result = responder(args, typeof options === 'function' ? undefined : options);
        const child = new (require('node:events').EventEmitter)();
        setImmediate(() => {
            if (result instanceof Error) {
                cb(result, '', '');
            } else {
                cb(null, result, '');
            }
            child.emit('close');
        });

        return child;
    };

    try {
        await fn();
    } finally {
        cp.execFile = original;
    }
}

function makeVideoUtil() {
    const configuration = { getConfig: () => ({ ffprobe: 'ffprobe', recorded: [] }) };

    return new VideoUtil(configuration, {});
}

test('getInfo は format 値が N/A のとき size と duration から bitRate を補う', async () => {
    const output = JSON.stringify({ format: { duration: '10', size: '1000', bit_rate: 'N/A' } });
    await withStubbedFfprobe(
        () => output,
        async () => {
            assert.deepEqual(await makeVideoUtil().getInfo('/fake/video.ts'), {
                duration: 10,
                size: 1000,
                bitRate: 800,
            });
        },
    );
});

test('getInfo は欠落・非有限の値を NaN にせず 0 として返す', async () => {
    const output = JSON.stringify({ format: { duration: 'N/A', size: 'Infinity', bit_rate: 'N/A' } });
    await withStubbedFfprobe(
        () => output,
        async () => {
            assert.deepEqual(await makeVideoUtil().getInfo('/fake/video.ts'), { duration: 0, size: 0, bitRate: 0 });
        },
    );
});

test('start_time / end_time から秒単位のチャプターを組み立てる', async () => {
    const output = JSON.stringify({
        chapters: [
            {
                id: 0,
                time_base: '1/1000',
                start: 0,
                start_time: '0.000000',
                end: 5000,
                end_time: '5.000000',
                tags: { title: 'OP' },
            },
            { id: 1, time_base: '1/1000', start: 5000, start_time: '5.000000', end: 15000, end_time: '15.000000' },
        ],
    });

    await withStubbedFfprobe(
        () => output,
        async () => {
            const chapters = await makeVideoUtil().getChapters('/fake/video.mp4');
            assert.deepEqual(chapters, [
                { id: 0, startAt: 0, endAt: 5, title: 'OP' },
                // title タグが無いチャプターは null になる
                { id: 1, startAt: 5, endAt: 15, title: null },
            ]);
        },
    );
});

test('start_time が無い場合は time_base × start から算出する', async () => {
    const output = JSON.stringify({
        chapters: [{ id: 0, time_base: '1/1000', start: 3000, end: 9000 }],
    });

    await withStubbedFfprobe(
        () => output,
        async () => {
            const chapters = await makeVideoUtil().getChapters('/fake/video.mp4');
            assert.equal(chapters.length, 1);
            assert.equal(chapters[0].startAt, 3);
            assert.equal(chapters[0].endAt, 9);
        },
    );
});

test('チャプターが無いファイルは空配列を返す', async () => {
    await withStubbedFfprobe(
        () => JSON.stringify({ chapters: [] }),
        async () => {
            assert.deepEqual(await makeVideoUtil().getChapters('/fake/video.mp4'), []);
        },
    );
});

test('CM 検出が実際に書いたチャプターを VideoUtil が読む', async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-cm-chapters-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const videoPath = path.join(directory, 'foo.ts');
    const childProcess = require('node:child_process');
    const originalSpawn = childProcess.spawn;
    childProcess.spawn = (_command, args) => {
        const child = new (require('node:events').EventEmitter)();
        child.stdout = new (require('node:stream').PassThrough)();
        child.stderr = new (require('node:stream').PassThrough)();
        child.kill = () => {};
        setImmediate(() => {
            if (args.includes('-show_chapters')) child.stdout.end(JSON.stringify({ chapters: [] }));
            else
                child.stderr.end(
                    'Duration: 00:01:00.00\nsilence_start: 9.5\nsilence_end: 10.5\nsilence_start: 24.5\nsilence_end: 25.5\nsilence_start: 39.5\nsilence_end: 40.5',
                );
            child.emit('close', 0);
        });
        return child;
    };

    try {
        const model = new CmDetectionManageModel(
            { getLogger: () => ({ system: { info() {}, warn() {}, error() {} } }) },
            { getConfig: () => ({ cmDetection: { enabled: true }, ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' }) },
            { add: task => task() },
            { findId: async () => ({ type: 'ts' }) },
            { getFullFilePathFromId: async () => videoPath },
        );
        await model.detect(1);
        assert.equal(fs.existsSync(ChapterFileUtil.getChapterFilePath(videoPath)), true);
        assert.equal(fs.existsSync(path.join(directory, 'foo.cm-detection.json')), true);

        await withStubbedFfprobe(
            () => JSON.stringify({ chapters: [], format: { duration: '60' } }),
            async () => {
                const chapters = await makeVideoUtil().getChapters(videoPath);
                assert.deepEqual(
                    chapters.map(chapter => chapter.title),
                    ['本編', 'CM', '本編'],
                );
                assert.deepEqual(
                    chapters.map(chapter => [chapter.startAt, chapter.endAt]),
                    [
                        [0, 10],
                        [10, 40],
                        [40, 60],
                    ],
                );
            },
        );
    } finally {
        childProcess.spawn = originalSpawn;
    }
});

test('音声 ES が 1 つの通常ステレオは副音声へ展開しない', async () => {
    const output = JSON.stringify({
        streams: [{ codec_name: 'aac', channels: 2, tags: { language: 'jpn' } }],
    });

    await withStubbedFfprobe(
        () => output,
        async () => {
            const tracks = await makeVideoUtil().getAudioTracks('/fake/video.ts');
            assert.equal(tracks.length, 1);
            assert.deepEqual(
                tracks.map(t => [t.track, t.name, t.isDualMono, t.streamIndex]),
                [['0', '主音声', false, 0]],
            );
        },
    );
});

test('音声 ES が複数ある場合はそれぞれ独立したトラックとして返す', async () => {
    const output = JSON.stringify({
        streams: [
            { codec_name: 'aac', channels: 2 },
            { codec_name: 'aac', channels: 2, tags: { title: '解説' } },
        ],
    });

    await withStubbedFfprobe(
        () => output,
        async () => {
            const tracks = await makeVideoUtil().getAudioTracks('/fake/video.ts');
            assert.deepEqual(
                tracks.map(t => [t.track, t.name, t.isDualMono]),
                [
                    ['0', '主音声', false],
                    // タイトルタグがあればそれを表示名に使う
                    ['1', '解説', false],
                ],
            );
        },
    );
});

test('遅れて始まる音声 ES も独立したトラックとして返す', async () => {
    const output = JSON.stringify({
        streams: [
            { index: 1, codec_name: 'aac', channels: 2, start_time: '81471.174500' },
            {
                index: 11,
                codec_name: 'aac',
                channels: 2,
                start_time: '81492.870500',
                tags: { title: 'オーディオコメンタリー' },
            },
        ],
    });
    let probeArgs;

    await withStubbedFfprobe(
        args => {
            probeArgs = args;
            return output;
        },
        async () => {
            const tracks = await makeVideoUtil().getAudioTracks('/fake/video.ts');
            assert.deepEqual(
                tracks.map(t => [t.track, t.streamIndex, t.channels, t.isDualMono, t.name]),
                [
                    ['0', 0, 2, false, '主音声'],
                    ['1', 1, 2, false, 'オーディオコメンタリー'],
                ],
            );
        },
    );

    assert.deepEqual(probeArgs, [
        '-analyzeduration',
        '10000000',
        '-probesize',
        '20000000',
        '-v',
        '0',
        '-show_streams',
        '-show_format',
        '-select_streams',
        'a',
        '-of',
        'json',
        '/fake/video.ts',
    ]);
});

test('録画中の音声 ES probe も完了録画と同じ有限上限を使いフレーム数を数えない', async () => {
    let probeArgs;

    await withStubbedFfprobe(
        args => {
            probeArgs = args;
            return JSON.stringify({ streams: [{ codec_name: 'aac', channels: 2 }] });
        },
        async () => {
            await makeVideoUtil().getAudioTracks('/fake/video.ts', { isRecording: true });
        },
    );

    assert.deepEqual(probeArgs, [
        '-analyzeduration',
        '10000000',
        '-probesize',
        '20000000',
        '-v',
        '0',
        '-show_streams',
        '-show_format',
        '-select_streams',
        'a',
        '-of',
        'json',
        '/fake/video.ts',
    ]);
});

test('全サービス録画の音声 probe は指定した本編サービスだけを見る', async () => {
    let probeArgs;
    await withStubbedFfprobe(
        args => {
            probeArgs = args;
            return JSON.stringify({ streams: [{ codec_name: 'aac', channels: 2 }] });
        },
        async () => {
            await makeVideoUtil().getAudioTracks('/fake/video.ts', { serviceId: 1024 });
        },
    );
    assert.equal(probeArgs[probeArgs.indexOf('-select_streams') + 1], 'p:1024:a');
});

test('音声 ES が複数あり channels=0 の ES を含む場合も独立したトラックとして返す', async () => {
    const output = JSON.stringify({
        streams: [
            { index: 1, codec_name: 'aac', channels: 2 },
            { index: 11, codec_name: 'aac', channels: 0, tags: { title: 'オーディオコメンタリー' } },
        ],
    });

    await withStubbedFfprobe(
        () => output,
        async () => {
            const tracks = await makeVideoUtil().getAudioTracks('/fake/video.ts');
            assert.deepEqual(
                tracks.map(t => [t.track, t.streamIndex, t.channels, t.isDualMono, t.name]),
                [
                    ['0', 0, 2, false, '主音声'],
                    ['1', 1, 0, false, 'オーディオコメンタリー'],
                ],
            );
        },
    );
});

test('モノラル 1 本だけの場合は展開しない (デュアルモノラルではありえないため)', async () => {
    await withStubbedFfprobe(
        () => JSON.stringify({ streams: [{ codec_name: 'aac', channels: 1 }] }),
        async () => {
            const tracks = await makeVideoUtil().getAudioTracks('/fake/video.ts');
            assert.equal(tracks.length, 1);
            assert.equal(tracks[0].track, '0');
            assert.equal(tracks[0].isDualMono, false);
        },
    );
});

test('ffprobe が失敗したら reject する', async () => {
    await withStubbedFfprobe(
        () => new Error('ffprobe failed'),
        async () => {
            await assert.rejects(() => makeVideoUtil().getChapters('/fake/video.mp4'));
            await assert.rejects(() => makeVideoUtil().getAudioTracks('/fake/video.mp4'));
        },
    );
});

test('すべての ffprobe 呼び出しに timeout と killSignal を設定する', async () => {
    const optionsList = [];

    await withStubbedFfprobe(
        (args, options) => {
            optionsList.push(options);
            return JSON.stringify({ format: { duration: '1', size: '2', bit_rate: '3' }, streams: [], chapters: [] });
        },
        async () => {
            const videoUtil = makeVideoUtil();
            await videoUtil.getDetailedInfo('/fake/video.mp4');
            await videoUtil.getChapters('/fake/video.mp4');
            await videoUtil.getAudioTracks('/fake/video.mp4');
            await videoUtil.getInfo('/fake/video.mp4');
        },
    );

    assert.equal(optionsList.length, 5);
    for (const options of optionsList) {
        assert.equal(typeof options.timeout, 'number');
        assert.ok(options.timeout > 0);
        assert.equal(options.killSignal, 'SIGKILL');
    }
});

test('詳細解析は最初のデコード frame transfer を優先し、frame probe 失敗時は stream 値へ戻す', async () => {
    await withStubbedFfprobe(
        args => {
            if (args.includes('-show_frames')) return JSON.stringify({ frames: [{ color_transfer: 'arib-std-b67' }] });
            return JSON.stringify({
                format: {},
                streams: [{ codec_type: 'video', codec_name: 'hevc', color_transfer: 'bt2020-10' }],
            });
        },
        async () => {
            assert.equal((await makeVideoUtil().getDetailedInfo('/fake/video.ts')).colorTransfer, 'arib-std-b67');
        },
    );

    await withStubbedFfprobe(
        args => {
            if (args.includes('-show_frames')) return new Error('first frame unavailable');
            return JSON.stringify({
                format: {},
                streams: [{ codec_type: 'video', codec_name: 'hevc', color_transfer: 'bt2020-10' }],
            });
        },
        async () => {
            assert.equal((await makeVideoUtil().getDetailedInfo('/fake/video.ts')).colorTransfer, 'bt2020-10');
        },
    );
});

test(
    '終了しない ffprobe は timeout 後に reject しプロセスを残さない',
    { skip: process.platform === 'win32' },
    async () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-ffprobe-'));
        const ffprobePath = path.join(tempDir, 'ffprobe-hang.js');
        const pidPath = path.join(tempDir, 'ffprobe.pid');
        fs.writeFileSync(
            ffprobePath,
            `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(pidPath)}, String(process.pid));\nsetInterval(() => {}, 1000);\n`,
        );
        fs.chmodSync(ffprobePath, 0o755);

        try {
            const videoUtil = new VideoUtil(
                { getConfig: () => ({ ffprobe: ffprobePath, recorded: [], ffprobeTimeout: 1 }) },
                {},
            );
            await assert.rejects(
                () => videoUtil.getDetailedInfo('/fake/video.mp4'),
                error => {
                    assert.equal(error.name, 'FfprobeTimeoutError');
                    return true;
                },
            );
            const pid = Number(fs.readFileSync(pidPath, 'utf8'));
            assert.ok(Number.isInteger(pid) && pid > 0);
            assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
        } finally {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    },
);

test('ffprobeTimeout は秒で受け取り、未指定・不正値は既定 30 秒、下限は 1 秒へ丸める', () => {
    const build = config => new VideoUtil({ getConfig: () => ({ ffprobe: 'ffprobe', recorded: [], ...config }) }, {});

    assert.equal(build({}).getFfprobeTimeoutMs(), 30000);
    assert.equal(build({ ffprobeTimeout: 60 }).getFfprobeTimeoutMs(), 60000);
    assert.equal(build({ ffprobeTimeout: 0.1 }).getFfprobeTimeoutMs(), 1000);
    assert.equal(build({ ffprobeTimeout: -5 }).getFfprobeTimeoutMs(), 30000);
    assert.equal(build({ ffprobeTimeout: 'x' }).getFfprobeTimeoutMs(), 30000);
});

test('CM 検出は ffmpeg の終了コード1を失敗として扱い、成果物を書かない', async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-cm-failure-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const videoPath = path.join(directory, 'broken.ts');
    const childProcess = require('node:child_process');
    const originalSpawn = childProcess.spawn;
    childProcess.spawn = (_command, args) => {
        const child = new (require('node:events').EventEmitter)();
        child.stdout = new (require('node:stream').PassThrough)();
        child.stderr = new (require('node:stream').PassThrough)();
        child.kill = () => {};
        setImmediate(() => {
            if (args.includes('-show_chapters')) {
                child.stdout.end(JSON.stringify({ chapters: [] }));
                child.emit('close', 0);
            } else {
                child.stderr.end('Duration: 00:01:00.00\ninvalid audio stream');
                child.emit('close', 1);
            }
        });
        return child;
    };
    try {
        const model = new CmDetectionManageModel(
            { getLogger: () => ({ system: { info() {}, warn() {}, error() {} } }) },
            { getConfig: () => ({ cmDetection: { enabled: true }, ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' }) },
            { add: task => task() },
            { findId: async () => ({ type: 'ts' }) },
            { getFullFilePathFromId: async () => videoPath },
        );
        await assert.rejects(model.detect(1), /process exited 1/);
        assert.equal(fs.existsSync(ChapterFileUtil.getChapterFilePath(videoPath)), false);
        assert.equal(fs.existsSync(path.join(directory, 'broken.cm-detection.json')), false);
    } finally {
        childProcess.spawn = originalSpawn;
    }
});

test('無音区間もCMも無い場合は判定JSONだけを書き、チャプターを作らない', async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-cm-empty-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const videoPath = path.join(directory, 'quiet.ts');
    const childProcess = require('node:child_process');
    const originalSpawn = childProcess.spawn;
    childProcess.spawn = (_command, args) => {
        const child = new (require('node:events').EventEmitter)();
        child.stdout = new (require('node:stream').PassThrough)();
        child.stderr = new (require('node:stream').PassThrough)();
        child.kill = () => {};
        setImmediate(() => {
            if (args.includes('-show_chapters')) child.stdout.end(JSON.stringify({ chapters: [] }));
            else child.stderr.end('Duration: 00:01:00.00');
            child.emit('close', 0);
        });
        return child;
    };
    try {
        const model = new CmDetectionManageModel(
            { getLogger: () => ({ system: { info() {}, warn() {}, error() {} } }) },
            { getConfig: () => ({ cmDetection: { enabled: true }, ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' }) },
            { add: task => task() },
            { findId: async () => ({ type: 'ts' }) },
            { getFullFilePathFromId: async () => videoPath },
        );
        await model.detect(1);
        await model.detect(1);
        assert.equal(fs.existsSync(ChapterFileUtil.getChapterFilePath(videoPath)), false);
        assert.equal(fs.existsSync(path.join(directory, 'quiet.cm-detection.json')), true);
    } finally {
        childProcess.spawn = originalSpawn;
    }
});

test('ffprobeのspawn失敗でもclose後にrejectする',{timeout:3000},async()=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'epg-no-probe-'));
    try{
        const model=new VideoUtil({getConfig:()=>({ffprobe:path.join(dir,'missing-executable'),recorded:[]})},{});
        await assert.rejects(model.getDetailedInfo('/fake/input.ts'),{code:'ENOENT'});
    }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
