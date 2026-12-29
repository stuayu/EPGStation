'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fsSync = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
    createOcrTileBandArgs,
    default: OcrTileAnalyzer,
} = require('../../dist/model/recorded/analysis/OcrTileAnalyzer');

function fakeChild(pid = 123) {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.pid = pid;
    child.killed = false;
    child.kill = () => {
        child.killed = true;
        setImmediate(() => child.emit('close', null, 'SIGKILL'));
        return true;
    };
    return child;
}

async function withTempDir(run) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'epg-ocr-tile-'));
    try {
        await run(dir);
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
}

const manifest = {
    version: 1,
    intervalSeconds: 10,
    frameWidth: 10,
    frameHeight: 10,
    columns: 2,
    rows: 1,
    frameCount: 2,
    timestamps: [1, 11],
};

test('切り出し引数は選択したフレームの上下20パーセントだけを指定する', () => {
    const top = createOcrTileBandArgs('tile.webp', 'top.png', manifest, 1, 'top');
    const bottom = createOcrTileBandArgs('tile.webp', 'bottom.png', manifest, 1, 'bottom');
    assert.equal(top[top.indexOf('-vf') + 1], 'crop=10:2:10:0');
    assert.equal(bottom[bottom.indexOf('-vf') + 1], 'crop=10:2:10:8');
    assert.equal(top.at(-1), 'top.png');
    assert.equal(bottom.at(-1), 'bottom.png');
});

test('既存タイルの上下帯だけを設定コマンドへ配列引数で渡し時刻ごとにまとめる', async () => {
    await withTempDir(async dir => {
        const calls = [];
        const priorities = [];
        const analyzer = new OcrTileAnalyzer(
            (command, args, options) => {
                calls.push({ command, args, options });
                const child = fakeChild(calls.length);
                setImmediate(() => {
                    if (command === 'tesseract') {
                        const input = args[0];
                        const frameIndex = input.includes(`${path.sep}0-`) ? 0 : 1;
                        const side = input.includes('-top.') ? 'top' : 'bottom';
                        const text = frameIndex === 0 || side === 'top' ? '  今日のニュース\n' : '速報です\r\n';
                        child.stdout.emit('data', Buffer.from(text));
                    }
                    child.emit('close', 0, null);
                });
                return child;
            },
            (...args) => priorities.push(args),
            'win32',
        );

        const result = await analyzer.analyze({
            ffmpeg: 'ffmpeg',
            command: 'tesseract',
            args: ['%INPUT%', 'stdout', '--lang', 'jpn'],
            tilePath: path.join(dir, 'existing.tile.webp'),
            manifest,
            workDirectory: dir,
        });

        assert.deepEqual(result, [
            { positionMs: 1000, text: '今日のニュース' },
            { positionMs: 11000, text: '今日のニュース\n速報です' },
        ]);
        assert.equal(calls.length, 8);
        assert.equal(calls.filter(call => call.command === 'ffmpeg').length, 4);
        assert.equal(calls.filter(call => call.command === 'tesseract').length, 4);
        assert.equal(calls.every(call => call.options.shell === false && call.options.windowsHide === true), true);
        const firstOcrArgs = calls.find(call => call.command === 'tesseract').args;
        assert.equal(firstOcrArgs[0].endsWith(`${path.sep}0-top.png`), true);
        assert.deepEqual(firstOcrArgs.slice(1), ['stdout', '--lang', 'jpn']);
        assert.deepEqual(priorities, calls.map((_call, index) => [index + 1, 19]));
        assert.deepEqual(await fs.readdir(dir), []);
    });
});

test('空のOCR結果は省き、OCRの失敗時はrejectして一時ファイルを片付ける', async () => {
    await withTempDir(async dir => {
        let count = 0;
        const analyzer = new OcrTileAnalyzer((command, _args, _options) => {
            count++;
            const child = fakeChild();
            setImmediate(() => child.emit('close', command === 'ocr' ? 2 : 0, null));
            return child;
        }, () => {});

        await assert.rejects(
            analyzer.analyze({
                ffmpeg: 'ffmpeg',
                command: 'ocr',
                args: ['%INPUT%'],
                tilePath: path.join(dir, 'tile.webp'),
                manifest: { ...manifest, frameCount: 1, timestamps: [0] },
                workDirectory: dir,
            }),
            /OcrTileProcessExit:2:null:/,
        );
        assert.equal(count, 2);
        assert.deepEqual(await fs.readdir(dir), []);
    });
});

test('設定コマンドが出力ファイルへ書いた結果を読み込み、空結果は索引対象にしない', async () => {
    await withTempDir(async dir => {
        const analyzer = new OcrTileAnalyzer((command, args, _options) => {
            const child = fakeChild();
            setImmediate(() => {
                if (command === 'ocr-to-file') fsSync.writeFileSync(args[1], '  固定テロップ\n');
                child.emit('close', 0, null);
            });
            return child;
        }, () => {});
        const result = await analyzer.analyze({
            ffmpeg: 'ffmpeg',
            command: 'ocr-to-file',
            args: ['%INPUT%', '%OUTPUT%'],
            tilePath: path.join(dir, 'tile.webp'),
            manifest: { ...manifest, frameCount: 1, timestamps: [0] },
            workDirectory: dir,
        });
        assert.deepEqual(result, [{ positionMs: 0, text: '固定テロップ' }]);
        assert.deepEqual(await fs.readdir(dir), []);
    });

    await withTempDir(async dir => {
        const analyzer = new OcrTileAnalyzer((_command, _args, _options) => {
            const child = fakeChild();
            setImmediate(() => child.emit('close', 0, null));
            return child;
        }, () => {});
        const result = await analyzer.analyze({
            ffmpeg: 'ffmpeg',
            command: 'ocr-empty',
            args: ['%INPUT%'],
            tilePath: path.join(dir, 'tile.webp'),
            manifest: { ...manifest, frameCount: 1, timestamps: [0] },
            workDirectory: dir,
        });
        assert.deepEqual(result, []);
    });
});

test('タイムアウトと出力上限超過で子プロセスを終了する', async () => {
    await withTempDir(async dir => {
        const timeoutAnalyzer = new OcrTileAnalyzer((_command, _args, _options) => fakeChild(), () => {});
        await assert.rejects(
            timeoutAnalyzer.analyze({
                ffmpeg: 'ffmpeg',
                command: 'ocr',
                args: ['%INPUT%'],
                tilePath: path.join(dir, 'tile.webp'),
                manifest: { ...manifest, frameCount: 1, timestamps: [0] },
                workDirectory: dir,
                timeoutMs: 2,
            }),
            /OcrTileProcessTimeout/,
        );

        let ocrProcess;
        const largeOutputAnalyzer = new OcrTileAnalyzer((command, _args, _options) => {
            const child = fakeChild();
            if (command === 'ocr') ocrProcess = child;
            setImmediate(() => {
                if (command === 'ocr') child.stdout.emit('data', Buffer.alloc(1024 * 1024 + 1, 120));
                else child.emit('close', 0, null);
            });
            return child;
        }, () => {});
        await assert.rejects(
            largeOutputAnalyzer.analyze({
                ffmpeg: 'ffmpeg',
                command: 'ocr',
                args: ['%INPUT%'],
                tilePath: path.join(dir, 'tile.webp'),
                manifest: { ...manifest, frameCount: 1, timestamps: [0] },
                workDirectory: dir,
            }),
            /OcrTileOutputTooLarge/,
        );
        assert.equal(ocrProcess.killed, true);
    });
});

test('kill 後も child の close まで次の解析キューを解放しない', async () => {
    await withTempDir(async dir => {
        let child;
        let settled = false;
        const analyzer = new OcrTileAnalyzer(() => {
            child = fakeChild();
            child.kill = () => {
                child.killed = true;
                return true;
            };
            return child;
        }, () => {});
        const pending = analyzer
            .analyze({
                ffmpeg: 'ffmpeg',
                command: 'ocr',
                args: ['%INPUT%'],
                tilePath: path.join(dir, 'tile.webp'),
                manifest: { ...manifest, frameCount: 1, timestamps: [0] },
                workDirectory: dir,
                timeoutMs: 2,
            })
            .catch(err => {
                settled = true;
                throw err;
            });
        await new Promise(resolve => setTimeout(resolve, 15));
        assert.equal(child.killed, true);
        assert.equal(settled, false);
        child.emit('close', null, 'SIGKILL');
        await assert.rejects(pending, /OcrTileProcessTimeout/);
        assert.equal(settled, true);
    });
});

test('不正な設定・manifest・timeoutを子プロセス起動前に拒否する', async () => {
    const analyzer = new OcrTileAnalyzer(() => {
        throw new Error('must not spawn');
    }, () => {});
    await withTempDir(async dir => {
        const base = {
            ffmpeg: 'ffmpeg',
            command: 'ocr',
            args: ['%INPUT%'],
            tilePath: path.join(dir, 'tile.webp'),
            manifest,
            workDirectory: dir,
        };
        await assert.rejects(analyzer.analyze({ ...base, command: ' ' }), /OcrTileCommandRequired/);
        await assert.rejects(analyzer.analyze({ ...base, args: [1] }), /OcrTileArgsInvalid/);
        await assert.rejects(
            analyzer.analyze({ ...base, manifest: { ...manifest, timestamps: [] } }),
            /OcrTileManifestInvalid/,
        );
        await assert.rejects(analyzer.analyze({ ...base, timeoutMs: 0 }), /OcrTileInvalidTimeout/);
        await assert.rejects(analyzer.analyze({ ...base, workDirectory: base.tilePath }), /OcrTileWorkDirectoryInvalid/);
    });
});
