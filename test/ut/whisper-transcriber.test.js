'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fsSync = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
    default: WhisperTranscriber,
    parseSrtCues,
} = require('../../dist/model/recorded/analysis/WhisperTranscriber');

function fakeChild(pid = 123) {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.pid = pid;
    child.killed = false;
    child.kill = () => {
        child.killed = true;
        return true;
    };
    return child;
}

async function withTempDir(run) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'epg-whisper-'));
    try {
        await run(dir);
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
}

test('SRT を時刻付き字幕へ変換し空行・装飾・重複を整理する', () => {
    const cues = parseSrtCues(
        '\uFEFF1\r\n00:00:01,250 --> 00:00:02,500\r\n<b>字幕</b>です\r\n\r\n' +
            '2\n00:00:01,250 --> 00:00:02,500\n<b>字幕</b>です\n\n' +
            '3\n00:00:03,0 --> 00:00:04,000\n{\\an8}\n\n' +
            '4\ninvalid --> 00:00:05,000\n除外\n',
    );
    assert.deepEqual(cues, [{ positionMs: 1250, text: '字幕です' }]);
});

test('音声をローカルWAVへ変換し設定引数を shell なしで Whisper に渡す', async () => {
    await withTempDir(async dir => {
        const calls = [];
        const priorityCalls = [];
        const fakeSpawn = (command, args, options) => {
            calls.push({ command, args, options });
            const child = fakeChild(calls.length + 100);
            if (command === 'whisper-local') {
                const outputBase = args[args.indexOf('-of') + 1];
                fsSync.writeFileSync(`${outputBase}.srt`, '1\n00:00:05,100 --> 00:00:06,000\n認識結果\n');
            }
            setImmediate(() => child.emit('close', 0, null));
            return child;
        };
        const transcriber = new WhisperTranscriber(fakeSpawn, (...args) => priorityCalls.push(args), 'win32');
        const cues = await transcriber.transcribe({
            ffmpeg: 'ffmpeg-local',
            command: 'whisper-local',
            args: ['-m', 'model.bin', '-f', '%INPUT%', '-of', '%OUTPUT%', '-osrt'],
            inputPath: '/recorded/program.ts',
            workDir: dir,
        });

        assert.deepEqual(cues, [{ positionMs: 5100, text: '認識結果' }]);
        assert.equal(calls.length, 2);
        assert.equal(calls[0].command, 'ffmpeg-local');
        assert.equal(calls[0].options.shell, false);
        assert.equal(calls[0].args[calls[0].args.indexOf('-i') + 1], '/recorded/program.ts');
        assert.equal(calls[0].args.includes('-vn'), true);
        assert.equal(calls[0].args[calls[0].args.indexOf('-ac') + 1], '1');
        assert.equal(calls[0].args[calls[0].args.indexOf('-ar') + 1], '16000');
        assert.equal(calls[0].args[calls[0].args.indexOf('-c:a') + 1], 'pcm_s16le');
        assert.equal(calls[0].args.at(-1).endsWith('audio.wav'), true);
        assert.deepEqual(calls[1].args.slice(0, 5), ['-m', 'model.bin', '-f', calls[0].args.at(-1), '-of']);
        assert.equal(calls[1].args[5].endsWith('/audio'), true);
        assert.equal(calls[1].options.shell, false);
        assert.equal(calls[1].options.windowsHide, true);
        assert.deepEqual(priorityCalls, [[101, 19], [102, 19]]);
        assert.deepEqual(await fs.readdir(dir), []);
    });
});

test('Whisper が失敗した場合も一時ファイルを削除する', async () => {
    await withTempDir(async dir => {
        let count = 0;
        const transcriber = new WhisperTranscriber((command, _args, _options) => {
            count++;
            const child = fakeChild();
            setImmediate(() => child.emit('close', command === 'ffmpeg' ? 0 : 2, null));
            return child;
        }, () => {});
        await assert.rejects(
            transcriber.transcribe({
                ffmpeg: 'ffmpeg',
                command: 'whisper',
                args: ['%INPUT%', '%OUTPUT%'],
                inputPath: 'input.ts',
                workDir: dir,
            }),
            /WhisperCommandExit:2:null:/,
        );
        assert.equal(count, 2);
        assert.deepEqual(await fs.readdir(dir), []);
    });
});

test('タイムアウトは kill 後の close まで Promise を終了しない', async () => {
    await withTempDir(async dir => {
        let whisperChild;
        let whisperFinished = false;
        const transcriber = new WhisperTranscriber((command, _args, _options) => {
            const child = fakeChild();
            if (command === 'whisper') whisperChild = child;
            else setImmediate(() => child.emit('close', 0, null));
            return child;
        }, () => {});
        const operation = transcriber
            .transcribe({
                ffmpeg: 'ffmpeg',
                command: 'whisper',
                args: ['%INPUT%', '%OUTPUT%'],
                inputPath: 'input.ts',
                workDir: dir,
                timeoutMs: 10,
            })
            .finally(() => {
                whisperFinished = true;
            });
        while (whisperChild === undefined) await new Promise(resolve => setImmediate(resolve));
        while (whisperChild.killed === false) await new Promise(resolve => setTimeout(resolve, 2));
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(whisperFinished, false);
        whisperChild.emit('close', null, 'SIGKILL');
        await assert.rejects(operation, /WhisperCommandTimeout/);
        assert.deepEqual(await fs.readdir(dir), []);
    });
});

test('外部コマンドが空なら起動前に拒否する', async () => {
    await withTempDir(async dir => {
        let spawned = false;
        const transcriber = new WhisperTranscriber(() => {
            spawned = true;
            return fakeChild();
        }, () => {});
        await assert.rejects(
            transcriber.transcribe({
                ffmpeg: 'ffmpeg',
                command: ' ',
                args: [],
                inputPath: 'input.ts',
                workDir: dir,
            }),
            /WhisperCommandIsEmpty/,
        );
        assert.equal(spawned, false);
    });
});
