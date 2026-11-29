'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const KeyframeIndexBuilder = require('../../dist/model/recorded/seekIndex/KeyframeIndexBuilder').default;

test('空の入力は RAP を返さない', () => {
    const builder = new KeyframeIndexBuilder();
    assert.deepEqual(builder.push(Buffer.alloc(0)), []);
    assert.deepEqual(builder.finish(), []);
});

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ffmpegAvailable = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
const ffprobeAvailable = spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;

function build(buffer, size, resumeAt = -1) {
    let builder = new KeyframeIndexBuilder();
    const result = [];
    for (let pos = 0; pos < buffer.length;) {
        let end = Math.min(buffer.length, pos + size);
        if (resumeAt > pos && resumeAt < end) end = resumeAt;
        result.push(...builder.push(buffer.subarray(pos, end)));
        pos = end;
        if (pos === resumeAt) builder = KeyframeIndexBuilder.restore(JSON.parse(JSON.stringify(builder.exportState())));
    }
    result.push(...builder.finish());
    return result;
}

for (const codec of ['mpeg2video', 'libx264', 'libx265']) {
    test(
        `${codec} の RAP は分割・復元によらず ffprobe と一致する`,
        { skip: !ffmpegAvailable || !ffprobeAvailable },
        t => {
            const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'epgs-keyframe-'));
            t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
            const input = path.join(directory, 'input.ts');
            const args = [
                '-hide_banner',
                '-loglevel',
                'error',
                '-f',
                'lavfi',
                '-i',
                'testsrc2=size=160x90:rate=5',
                '-t',
                '20',
                '-an',
                '-c:v',
                codec,
                '-threads',
                '1',
                '-g',
                '10',
                '-bf',
                '0',
            ];
            if (codec === 'libx265') args.push('-x265-params', 'pools=1:frame-threads=1:log-level=error');
            args.push('-f', 'mpegts', input);
            const generated = spawnSync('ffmpeg', args, { encoding: 'utf8' });
            if (generated.status !== 0 && /Unknown encoder|not found|not available/i.test(generated.stderr)) {
                t.skip(`${codec} encoder unavailable`);
                return;
            }
            assert.equal(generated.status, 0, generated.stderr);
            const bytes = fs.readFileSync(input);
            const reference = build(bytes, bytes.length);
            assert.ok(reference.length > 0, '映像 RAP が必要');
            if (codec === 'mpeg2video') {
                const streamInfo = spawnSync(
                    'ffprobe',
                    ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=id', '-of', 'json', input],
                    { encoding: 'utf8' },
                );
                assert.equal(streamInfo.status, 0, streamInfo.stderr);
                const videoPid = Number(JSON.parse(streamInfo.stdout).streams[0].id);
                const scrambled = Buffer.from(bytes);
                for (let i = 0; i + 188 <= scrambled.length; i += 188) {
                    const pid = ((scrambled[i + 1] & 31) << 8) | scrambled[i + 2];
                    if (pid === videoPid) scrambled[i + 3] |= 0x80;
                }
                assert.deepEqual(build(scrambled, 4096), [], 'スクランブル済み映像は無視する');
                const timeline = Buffer.from(bytes);
                const wrap = 2 ** 33;
                for (let n = 0; n < reference.length; n++) {
                    const offset = reference[n].offset;
                    const control = (timeline[offset + 3] >> 4) & 3;
                    let payload = offset + 4;
                    if (control & 2) payload += 1 + timeline[payload];
                    const pts = n < 4 ? (wrap - 270000 + n * 180000) % wrap : 900000 + (n - 4) * 180000;
                    const p = payload + 9;
                    timeline[p] = (timeline[p] & 0xf0) | (Math.floor(pts / 2 ** 29) & 14) | 1;
                    timeline[p + 1] = Math.floor(pts / 2 ** 22) & 255;
                    timeline[p + 2] = (Math.floor(pts / 2 ** 14) & 254) | 1;
                    timeline[p + 3] = Math.floor(pts / 2 ** 7) & 255;
                    timeline[p + 4] = ((pts % 128) << 1) | 1;
                    if (n === 4) {
                        assert.ok(
                            control & 2 && timeline[offset + 4] > 0,
                            'discontinuity を設定できる adaptation field',
                        );
                        timeline[offset + 5] |= 0x80;
                    }
                }
                const epochs = build(timeline, 4096);
                assert.deepEqual(
                    epochs.map(entry => entry.epoch),
                    reference.map((_, n) => (n < 4 ? 0 : 1)),
                );
                assert.deepEqual(
                    epochs.map(entry => entry.timeMs),
                    reference.map((_, n) => n * 2000),
                );
                // PAT/PMT は ffmpeg の短い単一パケット section を使う。
                const changed = Buffer.from(bytes);
                const newPid = videoPid + 32;
                let switching = false;
                let modifiedPmts = 0;
                for (let offset = 0; offset + 188 <= changed.length; offset += 188) {
                    const pid = ((changed[offset + 1] & 31) << 8) | changed[offset + 2];
                    const start = (changed[offset + 1] & 0x40) !== 0;
                    const control = (changed[offset + 3] >> 4) & 3;
                    let payload = offset + 4;
                    if (control & 2) payload += 1 + changed[payload];
                    if (start && control & 1 && payload + 20 < offset + 188) {
                        const section = payload + 1 + changed[payload];
                        if (section + 17 < offset + 188 && changed[section] === 2 && offset > bytes.length / 2) {
                            const end = section + 3 + (((changed[section + 1] & 15) << 8) | changed[section + 2]);
                            if (end <= offset + 188) {
                                let element =
                                    section + 12 + (((changed[section + 10] & 15) << 8) | changed[section + 11]);
                                while (element + 5 <= end - 4) {
                                    const elementaryPid = ((changed[element + 1] & 31) << 8) | changed[element + 2];
                                    if (elementaryPid === videoPid) {
                                        changed[element + 1] = (changed[element + 1] & 0xe0) | (newPid >> 8);
                                        changed[element + 2] = newPid & 255;
                                        changed[section + 5] = (changed[section + 5] & 0xc1) | 2;
                                        if ((((changed[section + 8] & 31) << 8) | changed[section + 9]) === videoPid) {
                                            changed[section + 8] = (changed[section + 8] & 0xe0) | (newPid >> 8);
                                            changed[section + 9] = newPid & 255;
                                        }
                                        switching = true;
                                        modifiedPmts++;
                                    }
                                    element += 5 + (((changed[element + 3] & 15) << 8) | changed[element + 4]);
                                }
                            }
                        }
                    }
                    if (switching && pid === videoPid) {
                        changed[offset + 1] = (changed[offset + 1] & 0xe0) | (newPid >> 8);
                        changed[offset + 2] = newPid & 255;
                    }
                }
                assert.ok(modifiedPmts > 0);
                assert.deepEqual(build(changed, 4096), reference, 'PMT の version と映像 PID の変更に追従する');
                const insertion = 188 * 8;
                const shifted = Buffer.concat([
                    bytes.subarray(0, insertion),
                    Buffer.from([0]),
                    bytes.subarray(insertion),
                ]);
                const shiftedResult = build(shifted, 4096);
                assert.deepEqual(
                    shiftedResult.map(entry => ({
                        ...entry,
                        offset: entry.offset >= insertion ? entry.offset - 1 : entry.offset,
                    })),
                    reference,
                    '同期ずれから復旧した後も実オフセットを保つ',
                );
            }

            for (const chunkSize of [1, 187, 188, 4096]) {
                assert.deepEqual(build(bytes, chunkSize), reference, `chunk=${chunkSize}`);
            }
            for (const position of [1, 187, 189, Math.floor(bytes.length / 2)]) {
                assert.deepEqual(build(bytes, 4096, position), reference, `restore=${position}`);
            }
            const probe = spawnSync(
                'ffprobe',
                [
                    '-v',
                    'error',
                    '-select_streams',
                    'v:0',
                    '-show_packets',
                    '-show_entries',
                    'packet=pts_time,flags',
                    '-of',
                    'json',
                    input,
                ],
                { encoding: 'utf8' },
            );
            assert.equal(probe.status, 0, probe.stderr);
            const expected = JSON.parse(probe.stdout)
                .packets.filter(packet => packet.flags.includes('K'))
                .map(packet => Number(packet.pts_time) * 1000);
            assert.equal(reference.length, expected.length);
            const maxDifference = Math.max(...reference.map((entry, i) => Math.abs(entry.ptsMs - expected[i])));
            t.diagnostic(
                `${codec}: RAP ${reference.length}, ffprobe ${expected.length}, 最大差 ${maxDifference.toFixed(3)} ms`,
            );
            assert.ok(maxDifference <= 1, `最大差 ${maxDifference} ms`);
        },
    );
}

test('音声のみの TS は RAP を返さない', { skip: !ffmpegAvailable }, t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'epgs-audio-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const input = path.join(directory, 'audio.ts');
    const generated = spawnSync(
        'ffmpeg',
        [
            '-hide_banner',
            '-loglevel',
            'error',
            '-f',
            'lavfi',
            '-i',
            'sine=frequency=1000',
            '-t',
            '1',
            '-c:a',
            'mp2',
            '-f',
            'mpegts',
            input,
        ],
        { encoding: 'utf8' },
    );
    assert.equal(generated.status, 0, generated.stderr);
    assert.deepEqual(build(fs.readFileSync(input), 187), []);
});

// PID と codec が確定した状態から、RAP の PTS を持つ実 TS パケットを投入する。
function timelineBuilder() {
    const builder = new KeyframeIndexBuilder();
    const state = builder.exportState();
    state.synced = true;
    state.videoPid = 256;
    state.pcrPid = 256;
    state.streamType = 0x1b;
    return KeyframeIndexBuilder.restore(state);
}

function rapPacket(pts, discontinuity = false) {
    const packet = Buffer.alloc(188, 0xff);
    packet.set([0x47, 0x41, 0x00, 0x30, 1, discontinuity ? 0x80 : 0], 0);
    const pes = Buffer.from([0, 0, 1, 0xe0, 0, 0, 0x80, 0x80, 5, 0, 0, 0, 0, 0, 0, 0, 1, 0x65, 0x80]);
    pes[9] = 0x21 | (Math.floor(pts / 2 ** 29) & 14);
    pes[10] = Math.floor(pts / 2 ** 22) & 255;
    pes[11] = (Math.floor(pts / 2 ** 14) & 254) | 1;
    pes[12] = Math.floor(pts / 2 ** 7) & 255;
    pes[13] = ((pts % 128) << 1) | 1;
    pes.copy(packet, 6);
    return packet;
}

test('PTS の 10 秒境界、跳躍と wrap は異なる epoch と時刻になる', () => {
    const wrap = 2 ** 33;
    for (const [pts, expectedTimes, expectedEpochs] of [
        [
            [0, 900000, 1800001],
            [0, 10000, 20000],
            [0, 0, 1],
        ],
        [
            [0, 180000, 324000000, 324180000],
            [0, 2000, 4000, 6000],
            [0, 0, 1, 1],
        ],
        [
            [324000000, 324180000, 180000, 360000],
            [0, 2000, 4000, 6000],
            [0, 0, 1, 1],
        ],
        [
            [wrap - 90000, 0, 90000],
            [0, 1000, 2000],
            [0, 0, 0],
        ],
    ]) {
        const result = timelineBuilder().push(Buffer.concat(pts.map(n => rapPacket(n))));
        assert.deepEqual(
            result.map(x => x.timeMs),
            expectedTimes,
        );
        assert.deepEqual(
            result.map(x => x.epoch),
            expectedEpochs,
        );
    }
});

test('標本のない連続不連続は 500ms、標本がある場合は次の不連続にも中央値を使う', () => {
    const cases = [
        { pts: [0, 9000000, 18000000], times: [0, 500, 1000] },
        { pts: [0, 180000, 9000000, 18000000], times: [0, 2000, 4000, 6000] },
    ];
    for (const { pts, times } of cases) {
        const entries = timelineBuilder().push(Buffer.concat(pts.map(n => rapPacket(n))));
        assert.deepEqual(
            entries.map(x => x.timeMs),
            times,
        );
    }
});

test('16 KiB 未満の遅い RAP を検出し、探索上限で切った PES だけを数える', () => {
    const continuation = () => {
        const packet = Buffer.alloc(188, 0xff);
        packet.set([0x47, 0x01, 0x00, 0x10]);
        return packet;
    };
    const noRap = rapPacket(0);
    noRap.fill(0xff, 20);
    const later = Array.from({ length: 30 }, continuation);
    later[28].set([0, 0, 1, 0x65, 0x80], 40);
    const builder = timelineBuilder();
    const entries = builder.push(Buffer.concat([noRap, ...later, rapPacket(90000)]));
    assert.equal(entries.length, 2);
    assert.equal(builder.exportState().truncatedPes, 0);

    const withoutRap = Array.from({ length: 100 }, continuation);
    const second = timelineBuilder();
    const truncated = second.push(Buffer.concat([noRap, ...withoutRap, rapPacket(90000)]));
    assert.equal(truncated.length, 1);
    assert.equal(second.exportState().truncatedPes, 1);
});
