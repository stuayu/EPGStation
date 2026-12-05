'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
    buildAmatsukazeCmArgs,
    frameToSeconds,
    parseFps,
    parseJlsResult,
    parseTrimAvs,
    selectLogoFiles,
    trimsToCommercials,
    computeVideoStartOffset,
    shiftCommercials,
} = require('../../dist/util/AmatsukazeCmUtil');
const {
    resolveCmDetectionConfig,
    isSafeJlsCommandName,
    shouldGenerateLogo,
    CM_GENERATED_LOGO_DIR,
} = require('../../dist/model/cmDetection/CmDetectionConfig');
const AmatsukazeLogoGenerator = require('../../dist/model/cmDetection/AmatsukazeLogoGenerator').default;
const AmatsukazeCmDetector = require('../../dist/model/cmDetection/AmatsukazeCmDetector').default;
const CmDetectionManageModel = require('../../dist/model/operator/cmDetection/CmDetectionManageModel').default;

// 実機 (薬屋のひとりごと 30 分) で AmatsukazeCLI --mode cm が出した結果
const TRIM = 'Trim(115,2960) ++ Trim(5658,22799) ++ Trim(25500,49414)\n';
const JLS = `     0    114    4  -5    0 :Nologo
   115   2811   90   0   90 :L
  2812   2960    5  -1    5 :Sponsor(add)
  2961   3859   30   0    0 :CM
  3860   4308   15  -1    0 :CM
  4309   4758   15   0    0 :CM
  4759   5657   30   0    0 :CM
  5658  22799  572  -1  572 :L
 22800  23250   15   1    0 :CM
 23251  25499   15  -1    0 :CM
 25500  45667  673  -1  673 :L
 45669  48366   90   2   90 :L
 48368  48964   20  -2   20 :Trailer(add)
 49415  49561    5  -3    5 :Trailer(cut)
 49562  54060   15   1    0 :CM
 54061  54112    2  -9    0 :Nologo
`;
const FPS = { num: 30000, den: 1001 };

test('Trim AVS と join_logo_scp の結果を読む', () => {
    assert.deepEqual(parseTrimAvs(TRIM), [
        { start: 115, end: 2960 },
        { start: 5658, end: 22799 },
        { start: 25500, end: 49414 },
    ]);
    assert.deepEqual(parseTrimAvs('Trim(10,5)'), []);
    assert.deepEqual(parseTrimAvs(''), []);
    const segments = parseJlsResult(JLS);
    assert.equal(segments.length, 16);
    assert.deepEqual(segments[3], { start: 2961, end: 3859, seconds: 30, label: 'CM' });
    assert.equal(segments[2].label, 'Sponsor(add)');
    assert.deepEqual(parseJlsResult('garbage\n\n'), []);
});

test('フレームレートを標準エラー出力から読む', () => {
    assert.deepEqual(parseFps('AMT [info] サイズ: 1440x1080 (16:9) FPS: 30000/1001\n'), FPS);
    assert.equal(parseFps('no fps here'), null);
    assert.equal(parseFps('FPS: 0/0'), null);
    assert.ok(Math.abs(frameToSeconds(30000, FPS) - 1001) < 1e-9);
});

test('本編 (Trim) の補集合を CM にし、番組の先頭・末尾の短い切り落としは CM にしない', () => {
    const { commercials, duration } = trimsToCommercials(parseTrimAvs(TRIM), 54113, FPS);
    // 先頭 0〜114 (3.8 秒) は CM ではない。内部の 2 つと、末尾の 49415〜54112 (約 150 秒) が CM
    assert.equal(commercials.length, 3);
    assert.ok(Math.abs(commercials[0].start - frameToSeconds(2961, FPS)) < 1e-9);
    assert.ok(Math.abs(commercials[0].end - frameToSeconds(5658, FPS)) < 1e-9);
    assert.ok(Math.abs(commercials[1].start - frameToSeconds(22800, FPS)) < 1e-9);
    assert.ok(Math.abs(commercials[2].start - frameToSeconds(49415, FPS)) < 1e-9);
    assert.ok(Math.abs(commercials[2].end - duration) < 1e-9);
    assert.ok(Math.abs(duration - 1805.6) < 0.1);
    // 本編だけ (CM なし)・全面 CM (本編なし)
    assert.deepEqual(trimsToCommercials([{ start: 0, end: 999 }], 1000, FPS).commercials, []);
    assert.equal(trimsToCommercials([], 3000, FPS).commercials.length, 1);
    // 内部の 1 秒未満の隙間は捨てる。末尾が 10 秒未満なら CM にしない
    assert.deepEqual(
        trimsToCommercials(
            [
                { start: 0, end: 99 },
                { start: 110, end: 999 },
            ],
            1000,
            FPS,
        ).commercials,
        [],
    );
    assert.deepEqual(trimsToCommercials([{ start: 0, end: 899 }], 1000, FPS).commercials, []);
});

test('ロゴは、サービス ID の一致するものだけを選ぶ', () => {
    const names = [
        'SID17424-1.lgd',
        'SID17424-2.lgd',
        'SID17440-1.lgd',
        'sid0017424-3.LGD',
        'SID174240-1.lgd',
        'readme.txt',
        'SID17424-1.lgd.bak',
    ];
    assert.deepEqual(selectLogoFiles(names, 17424), ['SID17424-1.lgd', 'SID17424-2.lgd', 'sid0017424-3.LGD']);
    assert.deepEqual(selectLogoFiles(names, 99999), []);
    assert.deepEqual(selectLogoFiles(names, null), []);
});

test('AmatsukazeCLI は CM 解析だけ (--mode cm) で、出力と作業は作業用ディレクトリへ向けて起動する', () => {
    const { executable, args } = buildAmatsukazeCmArgs({
        root: path.join('C:', 'DTV', 'Amatsukaze'),
        videoPath: 'E:/rec/番組.ts',
        workDir: path.join('D:', 'tmp', 'w'),
        serviceId: 17424,
        jlsCommand: 'JL_標準.txt',
        logoPaths: ['L1.lgd', 'L2.lgd'],
        extraArgs: ['--loose-logo-detection'],
    });
    assert.equal(executable, path.join('C:', 'DTV', 'Amatsukaze', 'exe_files', 'AmatsukazeCLI.exe'));
    assert.deepEqual(args.slice(0, 6), ['--mode', 'cm', '-i', 'E:/rec/番組.ts', '-s', '17424']);
    assert.ok(args.includes('--no-remove-tmp') && args.includes('--ignore-no-logo') && args.includes('--chapter'));
    // 入力の隣へ書き出す --copy-trimavs は使わない
    assert.equal(args.includes('--copy-trimavs'), false);
    assert.equal(args[args.indexOf('-o') + 1], path.join('D:', 'tmp', 'w', 'out.mp4'));
    assert.equal(args[args.indexOf('-w') + 1], path.join('D:', 'tmp', 'w'));
    assert.deepEqual(
        args.filter((a, i) => args[i - 1] === '--logo'),
        ['L1.lgd', 'L2.lgd'],
    );
    assert.equal(args.at(-1), '--loose-logo-detection');
    const noSid = buildAmatsukazeCmArgs({
        root: 'R',
        videoPath: 'v.ts',
        workDir: 'w',
        serviceId: null,
        jlsCommand: 'a.txt',
        logoPaths: [],
        extraArgs: [],
    });
    assert.equal(noSid.args.includes('-s'), false);
});

test('CM 検出の実効設定: 既定値・範囲・ルートの引き継ぎ・安全でないコマンド名', () => {
    const base = resolveCmDetectionConfig({});
    assert.deepEqual(base, {
        enabled: false,
        engine: 'silence',
        runOnImport: true,
        amatsukaze: {
            root: null,
            jlsCommand: 'JL_標準.txt',
            logoDir: null,
            generatedLogoDir: CM_GENERATED_LOGO_DIR,
            autoGenerateLogo: 'auto',
            timeoutMs: 1800000,
            fallbackToSilence: true,
            extraArgs: [],
        },
    });
    assert.equal(CM_GENERATED_LOGO_DIR.endsWith(path.join('data', 'cm-logos')), true);
    assert.equal(
        resolveCmDetectionConfig({
            cmDetection: { amatsukaze: { autoGenerateLogo: 'never', generatedLogoDir: ' /x/logos ' } },
        }).amatsukaze.autoGenerateLogo,
        'never',
    );
    assert.equal(
        resolveCmDetectionConfig({ cmDetection: { amatsukaze: { autoGenerateLogo: 'always' } } }).amatsukaze
            .autoGenerateLogo,
        'always',
    );
    assert.equal(
        resolveCmDetectionConfig({ cmDetection: { amatsukaze: { autoGenerateLogo: 'nonsense' } } }).amatsukaze
            .autoGenerateLogo,
        'auto',
    );
    assert.equal(
        resolveCmDetectionConfig({ cmDetection: { amatsukaze: { generatedLogoDir: ' /x/logos ' } } }).amatsukaze
            .generatedLogoDir,
        '/x/logos',
    );
    const full = resolveCmDetectionConfig({
        amatsukaze: { amatsukazeRoot: '/opt/amt' },
        cmDetection: {
            enabled: true,
            engine: 'amatsukaze',
            runOnImport: false,
            amatsukaze: { timeoutMs: 1, fallbackToSilence: false, jlsCommand: 'JL_NHK.txt', extraArgs: ['--x', 5] },
        },
    });
    assert.equal(full.engine, 'amatsukaze');
    assert.equal(full.runOnImport, false);
    assert.equal(full.amatsukaze.root, '/opt/amt');
    assert.equal(full.amatsukaze.logoDir, path.join('/opt/amt', 'logo'));
    assert.equal(full.amatsukaze.timeoutMs, 60000);
    assert.equal(full.amatsukaze.fallbackToSilence, false);
    assert.equal(full.amatsukaze.jlsCommand, 'JL_NHK.txt');
    assert.deepEqual(full.amatsukaze.extraArgs, ['--x']);
    assert.equal(
        resolveCmDetectionConfig({ cmDetection: { amatsukaze: { root: ' /r ', timeoutMs: 1e12 } } }).amatsukaze
            .timeoutMs,
        6 * 3600 * 1000,
    );
    assert.equal(resolveCmDetectionConfig({ cmDetection: { engine: 'nonsense' } }).engine, 'silence');
    // JL ディレクトリの外を指すコマンド名は使わない
    assert.equal(
        resolveCmDetectionConfig({ cmDetection: { amatsukaze: { jlsCommand: '../../evil.txt' } } }).amatsukaze
            .jlsCommand,
        'JL_標準.txt',
    );
    assert.equal(isSafeJlsCommandName('JL_標準.txt'), true);
    assert.equal(isSafeJlsCommandName('a/b.txt'), false);
    assert.equal(isSafeJlsCommandName('..'), false);
    assert.equal(isSafeJlsCommandName(''), false);
});

function makeRoot() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'epgs-amt-root-'));
    fs.mkdirSync(path.join(root, 'exe_files'));
    fs.mkdirSync(path.join(root, 'JL'));
    fs.mkdirSync(path.join(root, 'logo'));
    fs.writeFileSync(path.join(root, 'exe_files', 'AmatsukazeCLI.exe'), '');
    fs.writeFileSync(path.join(root, 'JL', 'JL_標準.txt'), '');
    fs.writeFileSync(path.join(root, 'logo', 'SID17424-1.lgd'), '');
    return root;
}

/** AmatsukazeCLI を模した子プロセス。作業用ディレクトリへ解析結果を書いて終わる */
function fakeSpawn({
    exitCode = 0,
    writeResult = true,
    stderr = 'AMT [info] サイズ: 1440x1080 (16:9) FPS: 30000/1001\n',
    hang = false,
} = {}) {
    const calls = [];
    const spawnFn = (executable, args) => {
        calls.push({ executable, args });
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.killed = false;
        child.kill = () => {
            child.killed = true;
            setImmediate(() => child.emit('close', null));
        };
        if (hang === false) {
            setImmediate(() => {
                if (writeResult) {
                    const work = args[args.indexOf('-w') + 1];
                    const dir = path.join(work, 'amt12345');
                    fs.mkdirSync(dir);
                    fs.writeFileSync(path.join(dir, 'trim0.avs'), TRIM);
                    fs.writeFileSync(path.join(dir, 'jls0.txt'), JLS);
                    fs.writeFileSync(path.join(dir, 'audio.wav'), 'x'.repeat(1000));
                }
                child.stderr.emit('data', Buffer.from(stderr));
                child.emit('close', exitCode);
            });
        }
        return child;
    };
    return { spawnFn, calls };
}

const settings = root => ({
    root,
    jlsCommand: 'JL_標準.txt',
    logoDir: path.join(root, 'logo'),
    generatedLogoDir: path.join(root, 'generated'),
    autoGenerateLogo: 'never',
    timeoutMs: 60000,
    fallbackToSilence: true,
    extraArgs: [],
});

test('検出: 解析結果から CM 区間・フレームレート・使ったロゴを返し、作業用ディレクトリは消す', async () => {
    const root = makeRoot();
    const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'epgs-amt-work-'));
    const { spawnFn, calls } = fakeSpawn();
    const result = await new AmatsukazeCmDetector(spawnFn).detect({
        videoPath: 'v.ts',
        serviceId: 17424,
        settings: settings(root),
        workRoot,
    });

    assert.equal(result.commercials.length, 3);
    assert.deepEqual(result.fps, FPS);
    assert.deepEqual(result.logos, ['SID17424-1.lgd']);
    assert.equal(result.segments.length, 16);
    assert.match(result.trim, /^Trim\(115,2960\)/);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].args.includes(path.join(root, 'logo', 'SID17424-1.lgd')));
    assert.deepEqual(fs.readdirSync(workRoot), []);
});

test('検出: Amatsukaze が無い・JL が無い・設定が無いときは、わかるエラーにする (子プロセスは起動しない)', async () => {
    const root = makeRoot();
    const { spawnFn, calls } = fakeSpawn();
    const detector = new AmatsukazeCmDetector(spawnFn);
    await assert.rejects(
        () => detector.detect({ videoPath: 'v', serviceId: null, settings: { ...settings(root), root: null } }),
        /AmatsukazeIsNotConfigured/,
    );
    await assert.rejects(
        () =>
            detector.detect({
                videoPath: 'v',
                serviceId: null,
                settings: { ...settings(root), root: path.join(root, 'nothing') },
            }),
        /AmatsukazeCliNotFound/,
    );
    await assert.rejects(
        () =>
            detector.detect({
                videoPath: 'v',
                serviceId: null,
                settings: { ...settings(root), jlsCommand: 'JL_無い.txt' },
            }),
        /AmatsukazeJlsCommandNotFound/,
    );
    assert.equal(calls.length, 0);
});

test('検出: 失敗 (終了コード・結果なし) と上限時間の超過で、作業用ディレクトリを残さない', async () => {
    const root = makeRoot();
    const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'epgs-amt-work-'));
    const failed = fakeSpawn({
        exitCode: 1,
        writeResult: false,
        stderr: 'AMT [error] Exception thrown\nMessage: ロゴが指定されていません\n',
    });
    await assert.rejects(
        () =>
            new AmatsukazeCmDetector(failed.spawnFn).detect({
                videoPath: 'v',
                serviceId: 1,
                settings: settings(root),
                workRoot,
            }),
        /AmatsukazeCmFailed:exit 1/,
    );
    const noResult = fakeSpawn({ writeResult: false });
    await assert.rejects(
        () =>
            new AmatsukazeCmDetector(noResult.spawnFn).detect({
                videoPath: 'v',
                serviceId: 1,
                settings: settings(root),
                workRoot,
            }),
        /AmatsukazeCmResultNotFound/,
    );
    const hang = fakeSpawn({ hang: true });
    await assert.rejects(
        () =>
            new AmatsukazeCmDetector(hang.spawnFn).detect({
                videoPath: 'v',
                serviceId: 1,
                settings: { ...settings(root), timeoutMs: 20 },
                workRoot,
            }),
        /AmatsukazeCmTimeout/,
    );
    assert.deepEqual(fs.readdirSync(workRoot), []);
});

// --- CmDetectionManageModel (engine = amatsukaze) ---

function buildModel({ config, detector, silenceOutput, probe }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgs-cm-model-'));
    const video = path.join(dir, 'rec.ts');
    fs.writeFileSync(video, 'x');
    const logs = [];
    const logger = {
        getLogger: () => ({ system: { info: m => logs.push(String(m)), warn: m => logs.push(String(m)), error() {} } }),
    };
    const tasks = [];
    const model = new CmDetectionManageModel(
        logger,
        { getConfig: () => ({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', ...config }) },
        { add: task => tasks.push(task) },
        { findId: async () => ({ id: 1, type: 'ts', recordedId: 7 }) },
        { getFullFilePathFromId: async () => video },
        { findId: async () => ({ id: 7, channelId: 3248517448 }) },
        { findId: async () => ({ id: 3248517448, serviceId: 17440 }) },
    );
    model.amatsukazeDetector = detector;
    model.run = async (command, args) => {
        if (command === 'ffprobe') {
            if (args.includes('format=duration:stream=codec_type,start_time')) {
                return {
                    output: JSON.stringify(
                        probe ?? {
                            format: { duration: '1806.2' },
                            streams: [
                                { codec_type: 'video', start_time: '45520.875' },
                                { codec_type: 'audio', start_time: '45520.5435' },
                            ],
                        },
                    ),
                    code: 0,
                };
            }
            return { output: JSON.stringify({ chapters: [] }), code: 0 };
        }
        return { output: silenceOutput ?? 'Duration: 00:01:00.00', code: 0 };
    };
    return { model, video, logs, tasks };
}
const amtResult = {
    duration: 1805.6,
    commercials: [{ start: 96, end: 189 }],
    fps: FPS,
    segments: [],
    trim: 'Trim(0,1)',
    logos: [],
    elapsedMs: 1234,
};
const amtConfig = { cmDetection: { enabled: true, engine: 'amatsukaze', amatsukaze: { root: '/r' } } };

test('取り込み: addImported は runOnImport が false のときは投入しない (録画完了の add とは別)', () => {
    const on = buildModel({ config: { cmDetection: { enabled: true } }, detector: {} });
    on.model.addImported(1);
    assert.equal(on.tasks.length, 1);
    const off = buildModel({ config: { cmDetection: { enabled: true, runOnImport: false } }, detector: {} });
    off.model.addImported(1);
    assert.equal(off.tasks.length, 0);
    off.model.add(1);
    assert.equal(off.tasks.length, 1);
    const disabled = buildModel({ config: { cmDetection: { enabled: false } }, detector: {} });
    disabled.model.addImported(1);
    assert.equal(disabled.tasks.length, 0);
});

test('amatsukaze 方式: 放送局のサービス ID を渡して検出し、チャプターと証拠 (方式・区間・根拠) を書く', async () => {
    const requests = [];
    const detector = { detect: async request => (requests.push(request), amtResult) };
    const { model, video } = buildModel({ config: amtConfig, detector });
    await model.detect(1);

    assert.equal(requests[0].serviceId, 17440);
    assert.equal(requests[0].videoPath, video);
    const evidence = JSON.parse(fs.readFileSync(video.replace(/\.ts$/, '.cm-detection.json'), 'utf8'));
    assert.equal(evidence.engine, 'amatsukaze');
    assert.equal(evidence.version, 2);
    assert.equal(evidence.chapterWritten, true);
    // 映像の先頭が音声より 0.3321 秒遅れて始まるので、その分だけ後ろへずらす
    assert.ok(Math.abs(evidence.videoStartOffset - 0.3321) < 1e-3);
    assert.ok(Math.abs(evidence.commercials[0].start - 96.3321) < 1e-3);
    assert.ok(Math.abs(evidence.commercials[0].end - 189.3321) < 1e-3);
    assert.equal(evidence.duration, 1806.2);
    const chapter = fs.readFileSync(video.replace(/\.ts$/, '.chapter.txt'), 'utf8');
    assert.match(chapter, /CHAPTER02=00:01:36\.332\nCHAPTER02NAME=CM/);
});

test('amatsukaze 方式: 解析に失敗したら無音のみの方式で続ける。fallbackToSilence が false ならエラー', async () => {
    const detector = {
        detect: async () => {
            throw new Error('AmatsukazeCliNotFound');
        },
    };
    const withFallback = buildModel({ config: amtConfig, detector, silenceOutput: 'Duration: 00:00:30.00' });
    await withFallback.model.detect(1);
    const evidence = JSON.parse(fs.readFileSync(withFallback.video.replace(/\.ts$/, '.cm-detection.json'), 'utf8'));
    assert.equal(evidence.engine, 'silence');
    assert.ok(withFallback.logs.some(line => line.includes('fall back to silence')));

    const strict = buildModel({
        config: {
            cmDetection: { enabled: true, engine: 'amatsukaze', amatsukaze: { root: '/r', fallbackToSilence: false } },
        },
        detector,
    });
    await assert.rejects(() => strict.model.detect(1), /AmatsukazeCliNotFound/);
});

test('方式を切り替えたら、EPGStation が作った前回の結果を作り直す。同じ方式なら再実行しない。利用者のチャプターには触れない', async () => {
    let calls = 0;
    const detector = { detect: async () => (calls++, amtResult) };
    const a = buildModel({ config: amtConfig, detector });
    // 前回は無音のみの方式 (engine なしの旧形式の証拠) で、チャプターも EPGStation が作った
    fs.writeFileSync(
        a.video.replace(/\.ts$/, '.cm-detection.json'),
        JSON.stringify({ version: 1, videoFileName: 'rec.ts', chapterWritten: true }),
    );
    fs.writeFileSync(a.video.replace(/\.ts$/, '.chapter.txt'), 'CHAPTER01=00:00:00.000\nCHAPTER01NAME=old\n');
    await a.model.detect(1);
    assert.equal(calls, 1);
    assert.match(fs.readFileSync(a.video.replace(/\.ts$/, '.chapter.txt'), 'utf8'), /CM/);
    await a.model.detect(1);
    assert.equal(calls, 1);

    // 証拠が無いチャプター (Amatsukaze・利用者が置いたもの) は、そのまま
    const b = buildModel({ config: amtConfig, detector });
    fs.writeFileSync(b.video.replace(/\.ts$/, '.chapter.txt'), 'CHAPTER01=00:00:00.000\nCHAPTER01NAME=mine\n');
    await b.model.detect(1);
    assert.equal(calls, 1);
    assert.match(fs.readFileSync(b.video.replace(/\.ts$/, '.chapter.txt'), 'utf8'), /mine/);
});

test('映像の開始のずれ: 音声が先に始まる分を求め、異常な値は使わず、CM 区間をずらして長さに収める', () => {
    assert.ok(
        Math.abs(
            computeVideoStartOffset([
                { codec_type: 'video', start_time: '45520.875300' },
                { codec_type: 'audio', start_time: '45520.543533' },
                { codec_type: 'subtitle', start_time: '45521.7' },
            ]) - 0.331767,
        ) < 1e-6,
    );
    assert.equal(computeVideoStartOffset([{ codec_type: 'video', start_time: '1.0' }]), 0);
    assert.equal(
        computeVideoStartOffset([
            { codec_type: 'video', start_time: '1.0' },
            { codec_type: 'audio', start_time: '2.0' },
        ]),
        0,
    );
    assert.equal(
        computeVideoStartOffset([
            { codec_type: 'video', start_time: '100' },
            { codec_type: 'audio', start_time: '1' },
        ]),
        0,
    );
    assert.equal(computeVideoStartOffset([{ codec_type: 'audio', start_time: '1' }]), 0);
    assert.equal(computeVideoStartOffset([{ codec_type: 'video', start_time: 'N/A' }]), 0);
    assert.equal(computeVideoStartOffset([]), 0);
    assert.deepEqual(
        shiftCommercials(
            [
                { start: 10, end: 20 },
                { start: 100, end: 110 },
            ],
            0.5,
            105,
        ),
        [
            { start: 10.5, end: 20.5 },
            { start: 100.5, end: 105 },
        ],
    );
    assert.deepEqual(shiftCommercials([{ start: 110, end: 120 }], 0.5, 105), []);
});

// --- ロゴの自動生成 ---

/** AmatsukazeGenLogo を模した子プロセス */
function fakeGenLogoSpawn({ exitCode = 0, writeOutput = true, size = 100 } = {}) {
    const calls = [];
    const spawnFn = (executable, args) => {
        calls.push({ executable, args });
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.kill = () => setImmediate(() => child.emit('close', null));
        setImmediate(() => {
            if (writeOutput) fs.writeFileSync(args[args.indexOf('-o') + 1], 'x'.repeat(size));
            child.stderr.emit('data', Buffer.from('GenLogoCLI saved'));
            child.emit('close', exitCode);
        });
        return child;
    };
    return { spawnFn, calls };
}

test('ロゴ生成: 録画から SID<サービス ID>-1.lgd を作って EPGStation 側のフォルダーへ置く。すでにあれば作り直さない', async () => {
    const root = makeRoot();
    fs.writeFileSync(path.join(root, 'exe_files', 'AmatsukazeGenLogo.exe'), '');
    const outDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'epgs-logos-')), 'cm-logos');
    const { spawnFn, calls } = fakeGenLogoSpawn();
    const generator = new AmatsukazeLogoGenerator(spawnFn);

    const created = await generator.generate({ root, videoPath: 'rec.ts', serviceId: 222, outDir, timeoutMs: 60000 });
    assert.equal(created, path.join(outDir, 'SID222-1.lgd'));
    assert.equal(fs.statSync(created).size, 100);
    assert.equal(calls[0].args[0], '-i');
    assert.equal(calls[0].args[1], 'rec.ts');
    // Amatsukaze のロゴフォルダーには書かない
    assert.deepEqual(fs.readdirSync(path.join(root, 'logo')), ['SID17424-1.lgd']);

    const again = await generator.generate({ root, videoPath: 'rec.ts', serviceId: 222, outDir, timeoutMs: 60000 });
    assert.equal(again, created);
    assert.equal(calls.length, 1);
});

test('ロゴ生成: 失敗・出力なし・実行ファイルなし・時間切れでは、壊れたロゴを残さない', async () => {
    const root = makeRoot();
    const outDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'epgs-logos-')), 'cm-logos');
    const missing = new AmatsukazeLogoGenerator(fakeGenLogoSpawn().spawnFn);
    await assert.rejects(
        () => missing.generate({ root, videoPath: 'v', serviceId: 1, outDir, timeoutMs: 1000 }),
        /AmatsukazeGenLogoNotFound/,
    );

    fs.writeFileSync(path.join(root, 'exe_files', 'AmatsukazeGenLogo.exe'), '');
    await assert.rejects(
        () =>
            new AmatsukazeLogoGenerator(fakeGenLogoSpawn({ exitCode: 1, writeOutput: false }).spawnFn).generate({
                root,
                videoPath: 'v',
                serviceId: 1,
                outDir,
                timeoutMs: 1000,
            }),
        /AmatsukazeGenLogoFailed:exit 1/,
    );
    await assert.rejects(
        () =>
            new AmatsukazeLogoGenerator(fakeGenLogoSpawn({ writeOutput: false }).spawnFn).generate({
                root,
                videoPath: 'v',
                serviceId: 1,
                outDir,
                timeoutMs: 1000,
            }),
        /AmatsukazeGenLogoNoOutput/,
    );
    await assert.rejects(
        () =>
            new AmatsukazeLogoGenerator(fakeGenLogoSpawn({ size: 0 }).spawnFn).generate({
                root,
                videoPath: 'v',
                serviceId: 1,
                outDir,
                timeoutMs: 1000,
            }),
        /AmatsukazeGenLogoNoOutput/,
    );
    const hang = () => {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.kill = () => setImmediate(() => child.emit('close', null));
        return child;
    };
    await assert.rejects(
        () => new AmatsukazeLogoGenerator(hang).generate({ root, videoPath: 'v', serviceId: 1, outDir, timeoutMs: 20 }),
        /AmatsukazeGenLogoTimeout/,
    );
    assert.deepEqual(fs.readdirSync(outDir), []);
});

test('検出: ロゴの無い局は録画からロゴを作って解析し、作ったロゴが次回以降も使われる。作れなければロゴ無しで続ける', async () => {
    const root = makeRoot();
    fs.writeFileSync(path.join(root, 'exe_files', 'AmatsukazeGenLogo.exe'), '');
    const generatedDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'epgs-logos-')), 'cm-logos');
    const cfg = { ...settings(root), generatedLogoDir: generatedDir, autoGenerateLogo: 'always' };
    const cli = fakeSpawn();
    const gen = fakeGenLogoSpawn();
    const detector = new AmatsukazeCmDetector(cli.spawnFn, new AmatsukazeLogoGenerator(gen.spawnFn));

    // 17424 は Amatsukaze のロゴがある。ロゴを作らない
    const known = await detector.detect({ videoPath: 'v.ts', serviceId: 17424, settings: cfg });
    assert.equal(known.logoGenerated, false);
    assert.equal(gen.calls.length, 0);

    // 222 はロゴが無い。作って、そのロゴで解析する
    const first = await detector.detect({ videoPath: 'v.ts', serviceId: 222, settings: cfg });
    assert.equal(first.logoGenerated, true);
    assert.deepEqual(first.logos, ['SID222-1.lgd']);
    assert.equal(gen.calls.length, 1);
    assert.ok(cli.calls.at(-1).args.includes(path.join(generatedDir, 'SID222-1.lgd')));

    // 2 回目は、作ったロゴを使う (作り直さない)
    const second = await detector.detect({ videoPath: 'v2.ts', serviceId: 222, settings: cfg });
    assert.equal(second.logoGenerated, false);
    assert.deepEqual(second.logos, ['SID222-1.lgd']);
    assert.equal(gen.calls.length, 1);

    // サービス ID が分からない・自動生成が無効・生成に失敗したときは、ロゴ無しで続ける
    const failures = [];
    const failing = new AmatsukazeCmDetector(
        fakeSpawn().spawnFn,
        new AmatsukazeLogoGenerator(fakeGenLogoSpawn({ exitCode: 1, writeOutput: false }).spawnFn),
    );
    failing.onLogoGenerationFailed = err => failures.push(String(err));
    const noLogo = await failing.detect({ videoPath: 'v.ts', serviceId: 999, settings: cfg });
    assert.deepEqual(noLogo.logos, []);
    assert.equal(noLogo.logoGenerated, false);
    assert.equal(failures.length, 1);
    const unknownSid = await detector.detect({ videoPath: 'v.ts', serviceId: null, settings: cfg });
    assert.deepEqual(unknownSid.logos, []);
    const disabled = new AmatsukazeCmDetector(fakeSpawn().spawnFn, new AmatsukazeLogoGenerator(gen.spawnFn));
    await disabled.detect({ videoPath: 'v.ts', serviceId: 555, settings: { ...cfg, autoGenerateLogo: 'never' } });
    assert.equal(gen.calls.length, 1);
});

test('ロゴの自動生成: auto は地上波・BS・CS すべて。サービス ID が分からなければ作らない', () => {
    // BS12 = 222、BS 日テレ = 141 は作る。地上波 (ミヤギテレビ 17440、仙台放送 17432、TBC 17424) は作らない
    assert.equal(shouldGenerateLogo('auto', 222), true);
    assert.equal(shouldGenerateLogo('auto', 141), true);
    assert.equal(shouldGenerateLogo('auto', 17440), true);
    assert.equal(shouldGenerateLogo('auto', 17432), true);
    assert.equal(shouldGenerateLogo('auto', 0x4000 - 1), true);
    assert.equal(shouldGenerateLogo('auto', 0x4000), true);
    assert.equal(shouldGenerateLogo('always', 17440), true);
    assert.equal(shouldGenerateLogo('never', 222), false);
    assert.equal(shouldGenerateLogo('always', null), false);
    assert.equal(shouldGenerateLogo('auto', null), false);
});

test('検出 (auto): 地上波も BS もロゴを作る', async () => {
    const root = makeRoot();
    fs.writeFileSync(path.join(root, 'exe_files', 'AmatsukazeGenLogo.exe'), '');
    const generatedDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'epgs-logos-')), 'cm-logos');
    const gen = fakeGenLogoSpawn();
    const detector = new AmatsukazeCmDetector(fakeSpawn().spawnFn, new AmatsukazeLogoGenerator(gen.spawnFn));
    const cfg = { ...settings(root), generatedLogoDir: generatedDir, autoGenerateLogo: 'auto' };

    const terrestrial = await detector.detect({ videoPath: 'v.ts', serviceId: 17440, settings: cfg });
    assert.deepEqual(terrestrial.logos, ['SID17440-1.lgd']);
    assert.equal(gen.calls.length, 1);
    const bs = await detector.detect({ videoPath: 'v.ts', serviceId: 222, settings: cfg });
    assert.deepEqual(bs.logos, ['SID222-1.lgd']);
    assert.equal(bs.logoGenerated, true);
    assert.equal(gen.calls.length, 2);
});
