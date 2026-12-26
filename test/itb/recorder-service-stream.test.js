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

test('service stream は待機バッファと live TS を連結して書き込む', async () => {
    const recorder = makeRecorder({ startGateTimeoutMs: 0, programStreamMode: 'service', reconnectEnabled: false });
    const source = new PassThrough();
    // 即時 fallback の試験なので、開始時刻を現在に揃える。
    const now = Date.now();
    recorder.reserve = { ...reserve, startAt: now, endAt: now + 3600000 };
    recorder.stream = source;

    const waiting = recorder.waitForProgramStart();
    source.write(tsPackets(1));
    const buffered = await waiting;
    assert.equal(source.isPaused(), true);
    source.write(tsPackets(1, 0x101));

    const received = [];
    source.on('data', chunk => received.push(chunk));
    source.resume();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(Buffer.concat(buffered).length, 188);
    assert.equal(Buffer.concat(received).length, 188);
    assert.equal(Buffer.concat(received)[0], 0x47);
    source.destroy();
});

test('時刻指定予約は開始マージン 0 秒を使い startAt 到達時に開始可能になる', () => {
    const recorder = makeRecorder({ startMarginSec: 8, endMarginSec: 8 });
    recorder.reserve = { ...reserve, isTimeSpecified: true, startMarginSec: 0, endMarginSec: 0 };

    const timing = recorder.getTimingConfig();
    assert.equal(timing.startMarginMs, 0);
    assert.equal(timing.endMarginMs, 0);
    assert.equal(recorder.reserve.startAt - timing.startMarginMs, recorder.reserve.startAt);
});

test('録画開始時に待機 TS を書き込み、上流 EOF 後に finish する', async () => {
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

test('legacy program stream は最初の Mirakurun データで即時開始し EIT を二重待機しない', async () => {
    const recorder = makeRecorder({ startGateTimeoutMs: 60_000, programStreamMode: 'program' });
    const source = new PassThrough();
    recorder.reserve = { ...reserve };
    recorder.stream = source;

    const waiting = recorder.waitForProgramStart();
    source.write(Buffer.from('filtered-program-data'));
    const buffered = await waiting;
    assert.equal(Buffer.concat(buffered).toString(), 'filtered-program-data');
    assert.equal(source.isPaused(), true);
    source.destroy();
});

test('対象 present の一時的な切替は debounce 中の復帰で終了せず、確定した切替だけで終了する', async () => {
    const recorder = makeRecorder({ programStreamMode: 'service' });
    const source = new PassThrough();
    recorder.reserve = { ...reserve };
    recorder.stream = source;
    const originalDebounce = RecorderModel.BOUNDARY_END_DEBOUNCE_MS;
    RecorderModel.BOUNDARY_END_DEBOUNCE_MS = 10;
    try {
        recorder.setupProgramBoundaryMonitor([buildEitPacket(1, 123)]);
        source.write(buildEitPacket(2, 999));
        assert.equal(recorder.boundaryEndTimerId, null);
        source.write(buildEitPacket(1, 999, 1800, 12346));
        assert.equal(recorder.boundaryEndTimerId, null, '同じ SID の別ネットワークを無視する');
        source.write(buildEitPacket(1, 124, 1800, 12345, 1));
        assert.equal(recorder.boundaryEndTimerId, null, 'not running では終了しない');
        source.write(buildEitPacket(1, 124, 1800, 12345, 2));
        assert.equal(recorder.boundaryEndTimerId, null, 'starts soon では終了しない');

        source.write(buildEitPacket(1, 124));
        assert.notEqual(recorder.boundaryEndTimerId, null);
        source.write(buildEitPacket(1, 123));
        assert.equal(recorder.boundaryEndTimerId, null);
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.equal(source.destroyed, false);

        const closed = new Promise(resolve => source.once('close', resolve));
        source.write(buildEitPacket(1, 124));
        await closed;
        assert.equal(recorder.boundaryEndReason, 'present-event-changed');
    } finally {
        RecorderModel.BOUNDARY_END_DEBOUNCE_MS = originalDebounce;
        source.destroy();
    }
});

test('legacy program stream には EPGStation 側の終了境界 listener を追加しない', () => {
    const recorder = makeRecorder({ programStreamMode: 'program' });
    const source = new PassThrough();
    recorder.reserve = { ...reserve };
    recorder.stream = source;
    recorder.setupProgramBoundaryMonitor([buildEitPacket(1, 123)]);
    assert.equal(source.listenerCount('data'), 0);
    source.destroy();
});

test('未定番組の対象 present が続き計画終了へ近づくと上限内で延長して再計算する', async () => {
    const calls = [];
    const recorder = makeRecorder({ programStreamMode: 'service' });
    const now = Date.now();
    const targetEventId = reserve.programId % 100000;
    const plannedEndAt = now + 30_000;
    recorder.reserve = {
        ...reserve,
        startAt: now - 60_000,
        endAt: now + 3 * 60 * 60 * 1000,
        plannedEndAt,
        isTimeUndefined: true,
    };
    recorder.programDB = { findSchedule: async () => [] };
    recorder.reserveDB = { updatePlannedEndAt: async (...args) => {
        calls.push(['save', ...args]);
        return true;
    } };
    recorder.reservationManage = { recalculatePlanForReserve: async id => calls.push(['replan', id]) };
    const source = new PassThrough();
    recorder.stream = source;
    recorder.setupProgramBoundaryMonitor([buildEitPacket(1, targetEventId, null)]);

    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(calls.length, 2);
    assert.equal(calls[0][0], 'save');
    assert.equal(calls[0][1], recorder.reserve.id);
    assert.equal(calls[0][2], Math.min(plannedEndAt + 30 * 60 * 1000, recorder.reserve.endAt));
    assert.deepEqual(calls[1], ['replan', recorder.reserve.id]);
    assert.equal(recorder.reserve.endAt, now + 3 * 60 * 60 * 1000, '安全上限 endAt は維持');
    source.destroy();
});

test('録画準備中の endAt 変更 (延長) はブロックせず即 creator へ渡す', async () => {
    const calls = [];
    const recorder = makeRecorder(
        { programStreamMode: 'service' },
        { getCloseReason: () => null, changeEndAt: r => calls.push(r.endAt) },
    );
    const current = nearReserve();
    recorder.reserve = current;
    recorder.isPrepRecording = true;
    recorder.isRecording = false;

    const newReserve = { ...current, endAt: current.endAt + 600_000 };
    // 張り付き 2 分の間ずっと予約更新が止まらないこと (待ちを入れると 2 分かかる)
    const started = Date.now();
    await recorder.update(newReserve, true);
    assert.ok(Date.now() - started < 1000, `update がブロックしていない (${Date.now() - started}ms)`);

    assert.deepEqual(calls, [newReserve.endAt]);
    assert.equal(recorder.reserve.endAt, newReserve.endAt);
    clearEventRelayTimer(recorder);
});

test('録画中の延長でイベントリレー確認タイマーも張り直す', async () => {
    const recorder = makeRecorder(
        { programStreamMode: 'service' },
        { getCloseReason: () => null, changeEndAt: () => {} },
    );
    const current = nearReserve();
    recorder.reserve = current;
    recorder.isPrepRecording = false;
    recorder.isRecording = true;
    recorder.recordedId = null;

    assert.equal(recorder.eventRelayTimer.isPending, false);
    await recorder.update({ ...current, endAt: current.endAt + 600_000 }, true);
    assert.equal(recorder.eventRelayTimer.isPending, true, '延長でリレー確認タイマーが張られる');
    assert.equal(recorder.isEventRelayTimerSet, true);
    clearEventRelayTimer(recorder);
});

test('録画準備中の延長ではイベントリレー確認タイマーを張らない', async () => {
    const recorder = makeRecorder(
        { programStreamMode: 'service' },
        { getCloseReason: () => null, changeEndAt: () => {} },
    );
    const current = nearReserve();
    recorder.reserve = current;
    recorder.isPrepRecording = true;
    recorder.isRecording = false;

    await recorder.update({ ...current, endAt: current.endAt + 600_000 }, true);
    assert.equal(recorder.eventRelayTimer.isPending, false);
    clearEventRelayTimer(recorder);
});

test('resetTimer は一度でもリレー確認を仕掛けていれば張り直す', async () => {
    const recorder = makeRecorder(
        { programStreamMode: 'service' },
        { getCloseReason: () => null, changeEndAt: () => {} },
    );
    recorder.reserve = nearReserve();
    recorder.isRecording = true;

    // まだ仕掛けていない -> 何もしない
    assert.equal(recorder.resetTimer(), true);
    assert.equal(recorder.eventRelayTimer.isPending, false);

    // 仕掛けたあとは発火済みでも張り直す
    recorder.setEventRelayTimer(recorder.reserve);
    recorder.eventRelayTimer.clear();
    assert.equal(recorder.eventRelayTimer.isPending, false);
    assert.equal(recorder.resetTimer(), true);
    assert.equal(recorder.eventRelayTimer.isPending, true, '張り直された');
    clearEventRelayTimer(recorder);
});

test('録画中の endAt 変更は待たずに即ハードタイマーへ反映する', async () => {
    const calls = [];
    const recorder = makeRecorder(
        { programStreamMode: 'service' },
        { getCloseReason: () => null, changeEndAt: r => calls.push(r.endAt) },
    );
    const current = nearReserve();
    recorder.reserve = current;
    recorder.isPrepRecording = false;
    recorder.isRecording = true;
    recorder.recordedId = null;

    const newReserve = { ...current, endAt: current.endAt + 600_000 };
    await recorder.update(newReserve, true);
    assert.deepEqual(calls, [newReserve.endAt]);
    clearEventRelayTimer(recorder);
});

test('復帰後の setTimer は過去 attempt の終了理由と partial 結果を保持する', async () => {
    const recorder = makeRecorder({ programStreamMode: 'service' });
    recorder.config.recordedTmp = os.tmpdir();
    const now = Date.now();
    const recorded = { id: 1, isRecording: true, videoFiles: [], dropLogFileId: null };
    const session = { id: 1, state: 'RECORDING', recordedId: 1 };
    recorder.recordedDB = {
        removeRecording: async () => {
            recorded.isRecording = false;
        },
        findId: async () => recorded,
        updateOnce: async row => Object.assign(recorded, row),
        updateRecordingResult: async (_id, values) => Object.assign(recorded, values),
    };
    recorder.recordingSessionDB = {
        updateSession: async (_id, values) => Object.assign(session, values),
        findAttemptsBySessionId: async () => [],
    };
    recorder.sessionTracker.db = recorder.recordingSessionDB;
    recorder.recordingEvent = { emitFinishRecording() {} };
    const restored = recorder.setResumeTimer({ ...nearReserve(), programId: null }, true, {
        videoFile: { id: 1, parentDirectoryName: 'tmp', filePath: 'resume.ts', size: 188 },
        session,
        recorded,
        attempts: [{ closeReason: 'transport-lost', endedAt: now - 1000, firstDataAt: now - 2000 }],
    });
    recorder.videoFileId = null;

    try {
        assert.equal(restored, true);
        assert.deepEqual(recorder.sessionTracker.closeReasons, ['transport-lost']);
        await recorder.recEnd();
        assert.equal(recorded.endReason, 'transport-lost');
        assert.equal(recorded.recordingStatus, 'partial');
        assert.equal(session.endReason, 'transport-lost');
        assert.equal(session.resultStatus, 'partial');
    } finally {
        recorder.timer.clear();
    }
});

test('finish 終了時に各終了理由を info ログへ出す', async () => {
    for (const reason of ['canceled', 'boundary', 'scheduled-end', 'tuner-handoff']) {
        const recorder = makeRecorder({ programStreamMode: 'service' });
        const messages = [];
        const recorded = { id: 1, isRecording: true, videoFiles: [] };
        recorder.log.system.info = message => messages.push(message);
        recorder.reserve = { ...nearReserve(), isTimeSpecified: true, ruleId: null, isEventRelay: false };
        recorder.recordedId = recorded.id;
        recorder.recordedDB = {
            removeRecording: async () => {
                recorded.isRecording = false;
            },
            findId: async () => recorded,
            updateOnce: async row => Object.assign(recorded, row),
            updateRecordingResult: async (_id, values) => Object.assign(recorded, values),
        };
        recorder.recordingEvent = { emitFinishRecording() {} };
        recorder.boundaryEndReason = reason;
        recorder.sessionTracker.closeReasons = [reason];

        await recorder.recEnd();
        assert.ok(messages.includes(`recording end: reserveId: ${recorder.reserve.id}, reason: ${reason}`));
    }
});

test('legacy program stream は endAt 変更でハードタイマーを触らない', async () => {
    const calls = [];
    const recorder = makeRecorder(
        { programStreamMode: 'program' },
        { getCloseReason: () => null, changeEndAt: r => calls.push(r.endAt) },
    );
    const current = nearReserve();
    recorder.reserve = current;
    recorder.isPrepRecording = false;
    recorder.isRecording = true;
    recorder.recordedId = null;

    await recorder.update({ ...current, endAt: current.endAt + 600_000 }, true);
    assert.deepEqual(calls, []);
    clearEventRelayTimer(recorder);
});

test('遠い将来の開始ゲートで Node タイマー上限を超えず、開始後は待機を解除する', async t => {
    const MAX_DELAY = 2147483647;
    const recorder = makeRecorder({ programStreamMode: 'service' });
    const source = new PassThrough();
    const startAt = Date.now() + MAX_DELAY + 60000;
    recorder.reserve = { ...reserve, startAt, endAt: startAt + 3600000 };
    recorder.stream = source;
    const delays = [];
    const originalSetTimeout = global.setTimeout;
    t.mock.method(global, 'setTimeout', (callback, delay, ...args) => {
        delays.push(delay);
        return originalSetTimeout(callback, delay, ...args);
    });
    try {
        const waiting = recorder.waitForProgramStart();
        source.write(tsPackets(1));
        // 対象 event の present は早く始まった番組として受け入れる
        source.write(buildEitPacket(1, 123));
        await waiting;
        assert.ok(delays.length >= 3, '初回データ・soft・hard のタイマーを確認する');
        assert.ok(delays.every(delay => delay <= MAX_DELAY), JSON.stringify(delays));
        assert.equal(source.listenerCount('data'), 0);
        assert.equal(source.isPaused(), true);
    } finally {
        source.destroy();
    }
});


test('開始ゲートは同じ SID/EID の別ネットワークを無視する', async () => {
    const recorder = makeRecorder({ programStreamMode: 'service', startGateTimeoutMs: 60000 });
    const source = new PassThrough();
    const now = Date.now();
    recorder.reserve = { ...reserve, startAt: now, endAt: now + 3600000 };
    recorder.stream = source;
    let started = false;
    try {
        const waiting = recorder.waitForProgramStart().then(value => { started = true; return value; });
        source.write(buildEitPacket(1, 123, 1800, 12346));
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(started, false);
        source.write(buildEitPacket(1, 123));
        await waiting;
        assert.equal(started, true);
    } finally {
        source.destroy();
    }
});

test('録画中の EIT ストア更新は ONID/SID を照合し runningStatus を保持する', () => {
    const recorder = makeRecorder({ programStreamMode: 'service' });
    const source = new PassThrough();
    recorder.reserve = { ...reserve };
    const updates = [];
    const notifications = [];
    recorder.eitPresentStore = { update: (id, value) => updates.push([id, value]) };
    recorder.ipc = { notifyEitPresent: (id, value) => notifications.push([id, value]) };
    recorder.attachEitPresentMonitor(source);
    try {
        source.write(buildEitPacket(1, 123, 1800, 12346));
        source.write(buildEitPacket(2, 123));
        source.write(buildEitPacket(1, 123, 1800, 12345, 4));
        assert.equal(updates.length, 1);
        assert.equal(updates[0][0], reserve.channelId);
        assert.equal(updates[0][1].runningStatus, 4);
        assert.deepEqual(notifications, updates);
    } finally {
        source.destroy();
    }
});
test('closed actual TS -> post-close DB retries -> one committed outbox precedes callback, without reopening the file/tuner',async t=>{
 const {DataSource}=require('typeorm'),{randomUUID}=require('node:crypto'),SQLite=require('better-sqlite3');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'epg-r58-finalize-')),dbFile=path.join(dir,'app.db');
 const db=await new DataSource({type:'better-sqlite3',database:dbFile,entities:[path.resolve(__dirname,'../../dist/db/entities/*.js')],synchronize:true}).initialize();
 const observer=new SQLite(dbFile,{readonly:true});
 t.after(async()=>{observer.close();await db.destroy();fs.rmSync(dir,{recursive:true,force:true});});
 const {seed}=require('../support/auto-encode-outbox-probe.cjs'),{persistAutoEncodeFinish}=require('../../dist/model/service/encode/AutoEncodeHandoff');
 const id=4571,v=await seed(db,id),owner=randomUUID();
 const sr=db.getRepository('RecordingSession');await sr.update({id:v.sessionId},{state:'RECORDING'});
 const rec=makeRecorder({}),file=path.join(dir,id+'.ts'),source=tsPackets(20);
 const Sink=require('../../dist/model/operator/recording/RecordingSink').default,ws=fs.createWriteStream(file,{flags:'wx'});
 rec.config.recorded=[{name:'qa',path:dir}];rec.recordingSink=new Sink(ws,new PassThrough());rec.recordingSink.write(source);
 rec.reserve={...nearReserve(),...v.reserve,isTimeSpecified:true,programId:null};rec.boundaryEndReason='scheduled-end';
 rec.sessionTracker.session=await sr.findOneBy({id:v.sessionId});rec.recordedId=id;rec.videoFileId=v.sourceId;rec.isRecording=true;
 let attempts=0,events=0,waits=0,closes=0;ws.once('close',()=>closes++);
 rec.recordingSessionDB={updateSession:async (key,values)=>{if(values.state==='FINALIZING')throw Error('fixture initial transition lost');await sr.update({id:key},values);},findAttemptsBySessionId:async()=>[]};
 rec.sessionTracker.db=rec.recordingSessionDB;
 rec.recordedDB={finishWithAutoEncode:async input=>{assert.equal(ws.closed,true);if(++attempts<=6)throw Error('fixture terminal DB temporarily unavailable');
   await persistAutoEncodeFinish(db,input,owner);if(attempts===7)throw Error('fixture commit reply lost');},findId:key=>db.getRepository('Recorded').findOneBy({id:key})};
 rec.waitClosedAutoRetry=async()=>{if(++waits>8)throw Error('unexpected infinite retry');};
 rec.recordingEvent={emitFinishRecording(){events++;assert.equal(observer.prepare('SELECT COUNT(*) n FROM auto_encode_outbox WHERE state=?').get('pending').n,1);
   assert.equal(observer.prepare('SELECT isRecording FROM recorded WHERE id=?').get(id).isRecording,0);
   assert.equal(observer.prepare('SELECT state FROM recording_session WHERE id=?').get(v.sessionId).state,'FINISHED');}};
 await rec.recEnd();assert.equal(events,1);assert.equal(attempts,8);assert.equal(closes,1);assert.equal(rec.isRecording,false);
 assert.deepEqual(fs.readFileSync(file),source);await rec.recEnd();assert.equal(events,1);
});
