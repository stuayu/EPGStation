'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
    createSceneTileFfmpegArgs,
    createSceneTileManifest,
    default: SceneTileGenerator,
    getSceneTileManifestPath,
} = require('../../dist/model/operator/scene/SceneTileGenerator');

function fakeChild(pid = 123) {
    const child = new EventEmitter();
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
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'epg-scene-tile-'));
    try {
        await run(dir);
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
}

test('manifest は10秒刻みの時刻とタイル寸法を確定する', () => {
    assert.deepEqual(createSceneTileManifest(25), {
        version: 1,
        intervalSeconds: 10,
        frameWidth: 320,
        frameHeight: 180,
        columns: 10,
        rows: 1,
        frameCount: 3,
        timestamps: [0, 10, 20],
    });
    assert.throws(() => createSceneTileManifest(0), /SceneTileInvalidDuration/);
});

test('ffmpeg は一回の fps 抽出でWebPタイルを作り本編サービスのmapを挿入する', () => {
    const manifest = createSceneTileManifest(1800);
    const args = createSceneTileFfmpegArgs('recording.ts', 'tile.webp', manifest, ['-map', '0:p:103:v:0']);
    assert.equal(args.filter(arg => arg === '-i').length, 1);
    assert.equal(args[args.indexOf('-map') + 1], '0:p:103:v:0');
    assert.match(args[args.indexOf('-vf') + 1], /fps=1\/10/);
    assert.match(args[args.indexOf('-vf') + 1], /scale=320:180/);
    assert.match(args[args.indexOf('-vf') + 1], /tile=layout=18x10:nb_frames=180/);
    assert.equal(args.at(-1), 'tile.webp');
    assert.equal(getSceneTileManifestPath('/tiles/10.tile.webp'), '/tiles/10.tile.json');
});

test('生成はshellなしで一度だけ起動しWebPとJSON manifestを保存する', async () => {
    await withTempDir(async dir => {
        const outputPath = path.join(dir, '10.tile.webp');
        let spawnCount = 0;
        let spawnOptions;
        let setPriorityArgs;
        const generator = new SceneTileGenerator(
            (_command, _args, options) => {
                spawnCount++;
                spawnOptions = options;
                const child = fakeChild(42);
                setImmediate(() => child.emit('close', 0, null));
                return child;
            },
            (...args) => {
                setPriorityArgs = args;
            },
            'win32',
        );

        const result = await generator.generate({
            ffmpeg: 'ffmpeg',
            inputPath: 'recording.ts',
            outputPath,
            durationSeconds: 25,
            videoMapArgs: ['-map', '0:p:103:v:0'],
        });

        assert.equal(spawnCount, 1);
        assert.equal(spawnOptions.shell, false);
        assert.equal(spawnOptions.windowsHide, true);
        assert.deepEqual(setPriorityArgs, [42, 19]);
        assert.equal(JSON.parse(await fs.readFile(path.join(dir, '10.tile.json'), 'utf8')).frameCount, 3);
        assert.equal(result.timestamps.at(-1), 20);
    });
});

test('ffmpeg失敗時はrejectし途中のtileとJSONを削除する', async () => {
    await withTempDir(async dir => {
        const outputPath = path.join(dir, '11.tile.webp');
        const generator = new SceneTileGenerator((_command, _args, _options) => {
            const child = fakeChild();
            setImmediate(() => {
                child.stderr.emit('data', Buffer.from('decode failed'));
                child.emit('close', 1, null);
            });
            return child;
        }, () => {});
        await fs.writeFile(outputPath, 'partial');
        await fs.writeFile(path.join(dir, '11.tile.json'), '{}');

        await assert.rejects(
            generator.generate({ ffmpeg: 'ffmpeg', inputPath: 'bad.ts', outputPath, durationSeconds: 20 }),
            /SceneTileFfmpegExit:1:null:decode failed/,
        );
        await assert.rejects(fs.access(outputPath));
        await assert.rejects(fs.access(path.join(dir, '11.tile.json')));
    });
});

test('タイムアウトは子プロセスを終了してboundedにrejectする', async () => {
    const child = fakeChild();
    child.kill = () => {
        child.killed = true;
        setImmediate(() => child.emit('close', null, 'SIGKILL'));
        return true;
    };
    const generator = new SceneTileGenerator(() => child, () => {});
    await withTempDir(async dir => {
        await assert.rejects(
            generator.generate({
                ffmpeg: 'ffmpeg',
                inputPath: 'slow.ts',
                outputPath: path.join(dir, '12.tile.webp'),
                durationSeconds: 20,
                timeoutMs: 5,
            }),
            /SceneTileFfmpegTimeout/,
        );
        assert.equal(child.killed, true);
    });
});

test('Windows優先度設定が利用不可でも生成を継続する', async () => {
    await withTempDir(async dir => {
        const generator = new SceneTileGenerator(
            (_command, _args, _options) => {
                const child = fakeChild();
                setImmediate(() => child.emit('close', 0, null));
                return child;
            },
            () => {
                throw new Error('permission denied');
            },
            'win32',
        );
        await assert.doesNotReject(
            generator.generate({
                ffmpeg: 'ffmpeg',
                inputPath: 'recording.ts',
                outputPath: path.join(dir, '13.tile.webp'),
                durationSeconds: 20,
            }),
        );
    });
});

test('子プロセス起動errorはJSONを作らずにrejectする', async () => {
    await withTempDir(async dir => {
        const generator = new SceneTileGenerator((_command, _args, _options) => {
            const child = fakeChild();
            setImmediate(() => child.emit('error', new Error('spawn failed')));
            return child;
        }, () => {});
        const outputPath = path.join(dir, '14.tile.webp');
        await assert.rejects(
            generator.generate({
                ffmpeg: 'missing-ffmpeg',
                inputPath: 'recording.ts',
                outputPath,
                durationSeconds: 20,
            }),
            /spawn failed/,
        );
        await assert.rejects(fs.access(path.join(dir, '14.tile.json')));
    });
});
