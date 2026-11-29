'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Builder = require('../../dist/model/recorded/seekIndex/KeyframeIndexBuilder').default;
const File = require('../../dist/model/recorded/seekIndex/KeyframeIndexFile').default;
const Lookup = require('../../dist/model/recorded/seekIndex/KeyframeIndexLookup').default;
const Scanner = require('../../dist/model/recorded/seekIndex/KeyframeIndexScanner').default;

test('二分探索は指定時刻以前の最後、なければ先頭を返す', () => {
    const entries = [{ timeMs: 2 }, { timeMs: 5 }, { timeMs: 5 }, { timeMs: 10 }];
    assert.equal(Lookup.find([], 3), null);
    assert.equal(Lookup.find(entries, 1), entries[0]);
    assert.equal(Lookup.find(entries, 5), entries[2]);
    assert.equal(Lookup.find(entries, 99), entries[3]);
});

test('保存、再読込、追記判定、破損と切断を検査する', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'seek-index-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const source = path.join(dir, 'source.ts');
    const index = path.join(dir, 'index');
    const bytes = Buffer.alloc(1024, 3);
    await fs.writeFile(source, bytes);
    const builder = new Builder();
    builder.push(bytes);
    const header = {
        ...(await File.sourceInfo(source)),
        serviceId: null,
        codec: null,
        complete: true,
        builderState: builder.exportState(),
    };
    const entries = [
        { offset: 10, timeMs: 0, epoch: 0, kind: 'idr' },
        { offset: 200, timeMs: 100, epoch: 0, kind: 'i' },
    ];
    await File.write(index, { ...header, builderState: {} }, entries);
    assert.equal(await File.read(index, source), null);
    await File.write(index, header, entries);
    await File.write(index, header, entries);
    assert.deepEqual((await File.read(index, source)).entries, entries);
    assert.equal(await File.read(index, source, 'append'), null);
    const good = await fs.readFile(index);
    await fs.writeFile(index, good.subarray(0, good.length - 24));
    assert.equal(await File.read(index, source), null);
    const corrupt = Buffer.from(good);
    corrupt[corrupt.length - 20] ^= 1;
    await fs.writeFile(index, corrupt);
    assert.equal(await File.read(index, source), null);
    await fs.writeFile(index, good);
    await fs.appendFile(source, Buffer.alloc(50, 2));
    assert.equal(await File.read(index, source), null);
    assert.deepEqual((await File.read(index, source, 'append')).entries, entries);
    await fs.writeFile(source, Buffer.alloc(1074, 4));
    assert.equal(await File.read(index, source, 'append'), null);
});

test('空ファイルを作成し追記後にも再走査でき、abort を尊重する', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'seek-scanner-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const source = path.join(dir, 'source.ts');
    const index = path.join(dir, 'index');
    await fs.writeFile(source, '');
    const first = await Scanner.scan(source, index);
    assert.deepEqual(first.entries, []);
    assert.ok(await File.read(index, source));
    await fs.appendFile(source, Buffer.alloc(100, 0));
    const progress = [];
    const next = await Scanner.scan(source, index, { onProgress: (n, total) => progress.push([n, total]) });
    assert.deepEqual(next.entries, []);
    assert.deepEqual(progress, [
        [0, 100],
        [100, 100],
    ]);
    assert.ok(await File.read(index, source));
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(Scanner.scan(source, index, { signal: controller.signal }), { name: 'AbortError' });
});

test('rename が一時的に拒否されても再試行し、成功時は索引を残す', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'seek-rename-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const index = path.join(dir, 'index');
    const original = fs.rename;
    try {
        for (const code of ['EPERM', 'EBUSY', 'EACCES']) {
            let attempts = 0;
            fs.rename = async (...args) => {
                attempts++;
                if (attempts <= 5) throw Object.assign(new Error(code), { code });
                return original(...args);
            };
            await File.write(index, {}, []);
            assert.equal(attempts, 6);
            assert.ok((await fs.stat(index)).size > 0);
            assert.deepEqual((await fs.readdir(dir)).sort(), ['index']);
        }
    } finally {
        fs.rename = original;
    }
});

test('rename の再試行が尽きると一時ファイルを消してエラーを返す', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'seek-rename-fail-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const original = fs.rename;
    let attempts = 0;
    try {
        fs.rename = async () => {
            attempts++;
            throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        };
        await assert.rejects(File.write(path.join(dir, 'index'), {}, []), { code: 'EBUSY' });
        assert.equal(attempts, 6);
        assert.deepEqual(await fs.readdir(dir), []);
    } finally {
        fs.rename = original;
    }
});

const fsSync = require('node:fs');
const { spawnSync } = require('node:child_process');
const ffmpegAvailable = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

async function sampleTs(t) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'seek-growth-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'fixture.ts');
    const result = spawnSync(
        'ffmpeg',
        [
            '-hide_banner',
            '-loglevel',
            'error',
            '-f',
            'lavfi',
            '-i',
            'testsrc2=size=160x90:rate=5',
            '-t',
            '8',
            '-an',
            '-c:v',
            'mpeg2video',
            '-threads',
            '1',
            '-g',
            '5',
            '-bf',
            '0',
            '-f',
            'mpegts',
            file,
        ],
        { encoding: 'utf8' },
    );
    assert.equal(result.status, 0, result.stderr);
    return { dir, bytes: await fs.readFile(file) };
}

test(
    '走査中に成長した小さいファイルは開始時点まで保存し、追記で一括解析と一致する',
    { skip: !ffmpegAvailable },
    async t => {
        const { dir, bytes } = await sampleTs(t);
        const source = path.join(dir, 'source.ts');
        const index = path.join(dir, 'index');
        const initialSize = Math.floor(bytes.length / 2);
        await fs.writeFile(source, bytes.subarray(0, initialSize));
        let appended = false;
        const first = await Scanner.scan(source, index, {
            onProgress: () => {
                if (!appended) {
                    appended = true;
                    fsSync.appendFileSync(source, bytes.subarray(initialSize));
                }
            },
        });
        assert.equal(first.header.complete, false);
        assert.equal(first.header.sourceSize, initialSize);
        const resumed = await Scanner.scan(source, index);
        const full = await Scanner.scan(source, path.join(dir, 'fresh'));
        assert.ok(full.entries.length > 0);
        assert.deepEqual(
            (await File.read(index, source)).entries,
            (await File.read(path.join(dir, 'fresh'), source)).entries,
        );
        assert.equal(resumed.header.complete, true);
    },
);

test('追記時に指定 serviceId を解除すると元の指定の索引を再利用しない', { skip: !ffmpegAvailable }, async t => {
    const { dir, bytes } = await sampleTs(t);
    const source = path.join(dir, 'source.ts');
    const index = path.join(dir, 'index');
    const split = Math.floor(bytes.length / 2);
    await fs.writeFile(source, bytes.subarray(0, split));
    const first = await Scanner.scan(source, index, { serviceId: 999 });
    assert.equal(first.entries.length, 0);
    await fs.appendFile(source, bytes.subarray(split));
    const resumed = await Scanner.scan(source, index);
    const fresh = await Scanner.scan(source, path.join(dir, 'fresh'));
    assert.ok(fresh.entries.length > 0);
    assert.deepEqual(resumed.entries, fresh.entries);
});

test('走査中の縮小・先頭変更・ファイル差し替えは索引を保存しない', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'seek-source-change-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const source = path.join(dir, 'source.ts');
    const index = path.join(dir, 'index');
    const bytes = Buffer.alloc(4096, 7);
    for (const change of [
        () => fsSync.truncateSync(source, 100),
        () => fsSync.writeFileSync(source, Buffer.alloc(4096, 8)),
        () => {
            const replacement = path.join(dir, 'replacement');
            fsSync.writeFileSync(replacement, bytes);
            fsSync.renameSync(replacement, source);
        },
    ]) {
        await fs.writeFile(source, bytes);
        let changed = false;
        await assert.rejects(
            Scanner.scan(source, index, {
                onProgress: () => {
                    if (!changed) {
                        changed = true;
                        change();
                    }
                },
            }),
            /Source changed/,
        );
        await assert.rejects(fs.stat(index), { code: 'ENOENT' });
    }
});
