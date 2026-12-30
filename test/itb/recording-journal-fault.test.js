'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const test = require('node:test');
const aribts = require('aribts');
require('reflect-metadata');
const RecorderModel = require('../../dist/model/operator/recording/RecorderModel').default;

const logger = { system: { info() {}, debug() {}, warn() {}, error() {}, fatal() {} } };

const makeRecorder = (
    recording,
    streamCreator = {
        getCloseReason: () => null,
        markClose() {},
        closeStream(stream) {
            stream.destroy();
        },
    },
) =>
    new RecorderModel(
        { getLogger: () => logger },
        {
            getConfig: () => ({
                recording,
                timeSpecifiedStartMargin: 1,
                timeSpecifiedEndMargin: 1,
            }),
        },
        {},
        {},
        { updateFollowingSchedule: async () => {} },
        {},
        {},
        {},
        {},
        streamCreator,
        {},
        {},
        {},
        {},
        {},
        { emitUpdated() {} },
    );

const reserve = {
    id: 1,
    programId: 123450000100123,
    channelId: 1234500001,
    // 固定の日時にしない。開始ゲートなどのタイマーは予約の開始時刻から数えるため、固定値は日が経つと挙動が変わる
    startAt: Date.now(),
    endAt: Date.now() + 3_600_000,
    isFollowingSchedule: false,
};

// setTimeout の 32bit 上限を超えないよう、update() のテストは現在時刻基準の予約を使う
const nearReserve = () => ({ ...reserve, startAt: Date.now() + 60_000, endAt: Date.now() + 3_660_000 });

// endAt 変更時に張られるイベントリレー確認タイマーがテスト後に残らないようにする
const clearEventRelayTimer = recorder => {
    recorder.eventRelayTimer.clear();
};

const tsPackets = (count, pid = 0x100) => {
    const data = Buffer.alloc(count * 188, 0xff);
    for (let i = 0; i < count; i++) {
        const packet = data.subarray(i * 188, (i + 1) * 188);
        packet[0] = 0x47;
        packet[1] = (pid >> 8) & 0x1f;
        packet[2] = pid & 0xff;
        packet[3] = 0x10 | (i & 0x0f);
    }
    return data;
};

const buildEitPacket = (serviceId, eventId, durationSec = 1800, networkId = 12345, runningStatus = 0) => {
    const event = Buffer.alloc(16);
    event.writeUInt16BE(eventId, 0);
    event.fill(0xff, 2, 7);
    event[7] = durationSec === null ? 0xff : (durationSec >> 16) & 0xff;
    event[8] = durationSec === null ? 0xff : (durationSec >> 8) & 0xff;
    event[9] = durationSec === null ? 0xff : durationSec & 0xff;
    const header = Buffer.alloc(14);
    header[0] = 0x4e;
    const sectionLength = 11 + event.length;
    header[1] = 0x80 | ((sectionLength >> 8) & 0x0f);
    header[2] = sectionLength & 0xff;
    header.writeUInt16BE(serviceId, 3);
    header[5] = 0x01;
    header[6] = 0;
    header[7] = 1;
    header.writeUInt16BE(1, 8);
    header.writeUInt16BE(networkId, 10);
    event[10] = runningStatus << 5;
    header[13] = 0x4e;
    const section = Buffer.concat([header, event]);
    aribts.TsCrc32.calcToBuffer(section.subarray(0, -4)).copy(section, section.length - 4);
    const packet = Buffer.alloc(188, 0xff);
    packet[0] = 0x47;
    packet[1] = 0x40;
    packet[2] = 0x12;
    packet[3] = 0x10;
    packet[4] = 0;
    section.copy(packet, 5);
    return packet;
};

test('録画参照の台帳が使えなくても録画は開始して書き込める', async () => {
    const { recordingFileReferences } = require('../../dist/model/operator/storage/RecordingFileReferences');
    recordingFileReferences.failJournal();
    // 参照管理は無効になり、削除なども従来どおり実行できる
    assert.equal(recordingFileReferences.isAvailable(), false);
    assert.ok(recordingFileReferences.tryExclusive(1));
    const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'epgstation-recorder-pipe-race-'));
    const recPath = path.join(tempDir, 'race.ts');
    const recorder = makeRecorder({
        firstDataTimeoutMs: 25,
        programStreamMode: 'service',
        reconnectEnabled: false,
    });
    const source = new PassThrough();
    let started = 0;
    recorder.reserve = { ...reserve };
    recorder.stream = source;
    const waitingPackets = tsPackets(3, 0x102);
    recorder.waitForProgramStart = async () => [waitingPackets];
    recorder.setFollowingSchedule = async () => {};
    recorder.recordingUtil = { getRecPath: async () => ({ fullPath: recPath, parendDir: { name: 'test', path: tempDir }, subDir: '', fileName: 'race.ts' }) };
    recorder.addRecorded = async () => ({ id: 1 });
    recorder.setEndProcess = async () => {};
    recorder.setEventRelayTimer = () => {};
    recorder.recordingEvent = { emitStartRecording: () => started++ };

    try {
        await recorder.doRecord();
        assert.equal(started, 1);

        const finished = new Promise(resolve => recorder.recFile.once('finish', resolve));
        source.end();
        await finished;
        const recorded = await fs.promises.readFile(recPath);
        assert.equal(recorded.length, 3 * 188);
        assert.equal(recorded[0], 0x47);
        assert.deepEqual(recorded, waitingPackets);
    } finally {
        source.destroy();
        recorder.passThroughStreamForWrite?.destroy();
        recorder.recFile?.destroy();
        await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
});
