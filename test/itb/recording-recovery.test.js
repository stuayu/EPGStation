'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const test = require('node:test');
const { MirakurunRecordingStub, sendAndHold, sendThenReset } = require('../support/MirakurunRecordingStub');
const { RecorderHarness } = require('../support/RecorderHarness');
const RecordingManageModel = require('../../dist/model/operator/recording/RecordingManageModel').default;
const { countRecordingGaps } = require('../../dist/model/operator/recording/RecordingGapUtil');

const waitFor = async predicate => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
        if (await predicate()) return;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('timed out waiting for recorder state');
};

test('startup resumes the same recording after truncating an interrupted TS packet', async t => {
    const firstStub = new MirakurunRecordingStub([sendAndHold(40)]);
    const first = new RecorderHarness(firstStub);
    await first.start();
    const reserve = createReserve(99401, Date.now() + 10_000);
    reserve.programId = 12345001;
    first.recorder.setTimer(reserve, true);
    await waitFor(() => first.events.start.length === 1);

    await waitFor(async () => {
        try {
            return (await fs.stat(first.recorder.videoFileFullPath)).size >= 40 * 188;
        } catch {
            return false;
        }
    });
    const beforeCrashSize = (await fs.stat(first.recorder.videoFileFullPath)).size;
    await fs.appendFile(first.recorder.videoFileFullPath, Buffer.alloc(73, 0xa5));
    const beforeRecoverySize = (await fs.stat(first.recorder.videoFileFullPath)).size;
    const simulatedCrashAt = Date.now() - 3000;
    await fs.utimes(first.recorder.videoFileFullPath, simulatedCrashAt / 1000, simulatedCrashAt / 1000);
    const recordedRow = first.recorded[0];
    const session = first.recorder.sessionTracker.session;
    const attempts = first.recordingAttempts;
    const videoFile = first.videoFiles[0];
    const prepEventsBeforeRecovery = first.events.prep.length;
    const startEventsBeforeRecovery = first.events.start.length;
    reserve.isTimeSpecified = true;

    const secondStub = new MirakurunRecordingStub([sendAndHold(30, { conn: 2 })]);
    const second = new RecorderHarness(secondStub, { recording: { reconnectEnabled: true } });
    await second.start();
    t.after(async () => {
        second.recorder.isFinishing = true;
        second.recorder.upstreamSession?.stop('teardown');
        await second.recorder.recordingSink?.finish().catch(() => {});
        first.recorder.isFinishing = true;
        first.recorder.upstreamSession?.stop('teardown');
        await first.recorder.recordingSink?.finish().catch(() => {});
        await secondStub.stop();
        await firstStub.stop();
        await fs.rm(first.tempDir, { recursive: true, force: true });
        await fs.rm(second.tempDir, { recursive: true, force: true });
    });

    const config = second.recorder.config;
    config.recorded = [{ name: first.tempDir, path: first.tempDir }];
    second.recorder.configuration = first.recorder.configuration;
    second.recorder.recordedDB = first.recorder.recordedDB;
    second.recorder.recordingSessionDB = first.recorder.recordingSessionDB;
    second.recorder.sessionTracker.db = first.recorder.recordingSessionDB;
    second.recorder.videoFileDB = first.recorder.videoFileDB;
    second.recorder.reserveDB = { findId: async id => (id === reserve.id ? reserve : null) };
    second.recorder.recordingEvent = first.recorder.recordingEvent;
    second.recorder.recordedHistoryDB = first.recorder.recordedHistoryDB;
    second.recorder.recordingUtil = first.recorder.recordingUtil;
    second.recorder.channelDB = first.recorder.channelDB;
    second.recorder.programDB = first.recorder.programDB;
    second.recorder.dropLogFileDB = first.recorder.dropLogFileDB;
    second.recorder.dropChecker = first.recorder.dropChecker;
    second.recorder.notification = first.recorder.notification;
    second.recorder.reserveEvent = first.recorder.reserveEvent;
    second.recorder.eitPresentStore = first.recorder.eitPresentStore;

    const manager = Object.create(RecordingManageModel.prototype);
    manager.log = first.recorder.log;
    manager.config = config;
    manager.provider = async () => second.recorder;
    manager.recordingSessionDB = first.recorder.recordingSessionDB;
    manager.recordedDB = {
        findRecordingContinuation: async () => null,
        findId: id => first.recorder.recordedDB.findId(id),
        findAll: async () => [[recordedRow], 1],
        removeRecording: id => first.recorder.recordedDB.removeRecording(id),
        updateOnce: row => first.recorder.recordedDB.updateOnce(row),
        updateRecordingResult: (id, values) => first.recorder.recordedDB.updateRecordingResult(id, values),
    };
    manager.reserveDB = { findId: async id => (id === reserve.id ? reserve : null) };
    manager.recordingUtil = first.recorder.recordingUtil;
    manager.recordingEvent = first.recorder.recordingEvent;
    manager.recordingIndex = {};
    second.recordingStreamCreator.setTuner([{ index: 0, name: 'test', types: ['GR'] }]);

    let resumeEventRelayCalls = 0;
    second.recorder.setEventRelayTimer = () => resumeEventRelayCalls++;
    await manager.cleanup();
    const afterRecoverySize = (await fs.stat(first.recorder.videoFileFullPath)).size;
    assert.equal(afterRecoverySize, Math.floor(beforeRecoverySize / 188) * 188);
    assert.equal(beforeRecoverySize - afterRecoverySize, beforeRecoverySize % 188);
    assert.equal(first.videoFiles.length, 1);
    assert.equal(recordedRow.id, session.recordedId);

    await manager.update({ update: [{ ...reserve }] });
    assert.equal(manager.recordingIndex[reserve.id], second.recorder, 'EPG update must reuse the resumed recorder');
    assert.equal(session.state, 'RECORDING');
    assert.equal(manager.hasReserve(reserve.id), true);

    await waitFor(() => attempts.length === 2 && attempts[1].firstDataAt !== null);
    assert.ok(
        second.recordingStreamCreator.getActiveTunerAssignments().some(item => item.reserveId === reserve.id),
        'resumed recorder is registered in the tuner ledger',
    );
    assert.equal(attempts.length, 2);
    assert.equal(attempts[0].fileOffsetEnd, beforeRecoverySize);
    assert.equal(attempts[1].fileOffsetStart, afterRecoverySize);
    assert.ok(attempts[1].firstDataAt - attempts[0].endedAt >= 2900);
    assert.ok(attempts[1].firstDataAt - attempts[0].endedAt < 10_000);
    t.diagnostic(
        `crash file bytes ${beforeRecoverySize} -> ${afterRecoverySize}; attempts ${attempts.length}; ` +
            `gap ${attempts[1].firstDataAt - attempts[0].endedAt} ms; recordedId ${recordedRow.id} preserved`,
    );
    assert.equal(first.events.prep.length, prepEventsBeforeRecovery, 'resume must not repeat prestart command event');
    assert.equal(first.events.start.length, startEventsBeforeRecovery, 'resume must not emit a duplicate start event');
    assert.equal(resumeEventRelayCalls, 0, 'resume must not start an event relay notification');
    assert.equal(first.videoFiles.length, 1);
    assert.equal(recordedRow.id, session.recordedId);

    second.recordingStreamCreator.closeStream(second.recorder.stream, 'scheduled-end');
    await waitFor(() => first.events.finish.length === 1);
    const finalSize = (await fs.stat(first.recorder.videoFileFullPath)).size;
    assert.equal(finalSize % 188, 0);
    assert.equal(recordedRow.recordingStatus, 'partial');
    assert.equal(session.resultStatus, 'partial', 'process-restart gap alone makes the session partial');
    assert.equal(recordedRow.id, session.recordedId);
    assert.equal(attempts[0].closeReason, 'process-restart');
    assert.equal(countRecordingGaps(attempts), 1, 'one process-restart gap is counted');
    assert.equal(recordedRow.transportGapCount, 1);
    const { decideRecordingFinishPolicy } = require('../../dist/util/RecordingResult');
    assert.equal(decideRecordingFinishPolicy(recordedRow.recordingStatus).removeOriginal, 'never');
});

test('再起動で WAITING_BOUNDARY session を canceled で閉じ、同じ予約を新規録画する', async t => {
    const stub = new MirakurunRecordingStub([sendAndHold(30)]);
    const harness = new RecorderHarness(stub);
    await harness.start();
    t.after(() => harness.cleanup());

    const reserve = createReserve(99405, Date.now() + 10_000);
    reserve.programId = null;
    reserve.startAt -= 1000;
    harness.recordingSessions.push({
        id: 90,
        reserveId: reserve.id,
        recordedId: null,
        state: 'WAITING_BOUNDARY',
        resultStatus: null,
        endReason: null,
    });
    harness.recordingAttempts.push({ id: 90, sessionId: 90, endedAt: null, closeReason: null });

    const manager = Object.create(RecordingManageModel.prototype);
    manager.log = harness.recorder.log;
    manager.config = harness.recorder.config;
    manager.provider = async () => harness.recorder;
    manager.recordingSessionDB = harness.recordingSessionDB;
    manager.recordedDB = { ...harness.recordedDB, findAll: async () => [[], 0] };
    manager.reserveDB = {
        findId: async id => (id === reserve.id ? reserve : null),
        findLists: async () => [reserve],
    };
    manager.recordingUtil = harness.recordingUtil;
    manager.recordingEvent = harness.recordingEvent;
    manager.recordingIndex = {};

    await manager.cleanup();
    assert.equal(harness.recordingSessions[0].state, 'FINISHED');
    assert.equal(harness.recordingSessions[0].resultStatus, 'canceled');
    assert.equal(harness.recordingSessions[0].endReason, 'process-restart');
    assert.equal(harness.recordingAttempts[0].closeReason, 'process-restart');
    await manager.setupStartupTimers();

    await waitFor(() => harness.events.start.length === 1);
    await waitFor(() => harness.recordingAttempts.length === 2 && harness.recordingAttempts[1].firstDataAt !== null);
    harness.recordingStreamCreator.closeStream(harness.recorder.stream, 'scheduled-end');
    await waitFor(() => harness.events.finish.length === 1);
    assert.equal(harness.recorded.length, 1);
    assert.equal(harness.recordingSessions.length, 2);
    assert.equal(harness.recordingSessions[1].reserveId, reserve.id);
    assert.equal(harness.recordingSessions[1].resultStatus, 'completed');
});

test('expired manual recovery finalizes partial and leaves the reservation untouched', async () => {
    const manager = Object.create(RecordingManageModel.prototype);
    const now = Date.now();
    const reserve = { id: 99402, ruleId: null, startAt: now - 5000, endAt: now - 1000 };
    const recorded = {
        id: 12,
        reserveId: reserve.id,
        isRecording: true,
        videoFiles: [],
        recordingStatus: null,
        endReason: null,
    };
    const session = { id: 34, recordedId: recorded.id, state: 'RECORDING', reserveId: reserve.id };
    const finishEvents = [];
    let resumeAttempts = 0;
    manager.log = { system: { info() {}, warn() {}, error() {}, fatal() {} } };
    manager.config = { recorded: [], recording: {}, timeSpecifiedStartMargin: 0, timeSpecifiedEndMargin: 0 };
    manager.recordingSessionDB = {
        deleteOrphanSessionsBefore: async () => 0,
        findByState: async state => (state === 'RECORDING' ? [session] : []),
        updateSession: async (id, values) => Object.assign(session, values),
        findAttemptsBySessionId: async () => [],
    };
    manager.recordedDB = {
        findRecordingContinuation: async () => null,
        findId: async () => recorded,
        findAll: async () => [[recorded], 1],
        removeRecording: async () => {
            recorded.isRecording = false;
        },
        updateOnce: async row => Object.assign(recorded, row),
        updateRecordingResult: async (_id, values) => Object.assign(recorded, values),
    };
    manager.reserveDB = { findId: async id => (id === reserve.id ? reserve : null) };
    manager.provider = async () => ({
        setResumeTimer() {
            resumeAttempts++;
            return true;
        },
    });
    manager.recordingUtil = { updateVideoFileSize: async () => {} };
    manager.recordingEvent = { emitFinishRecording: (...args) => finishEvents.push(args) };

    await manager.cleanup();
    assert.equal(resumeAttempts, 0);
    assert.equal(session.resultStatus, 'partial');
    assert.equal(session.endReason, 'process-restart');
    assert.equal(recorded.recordingStatus, 'partial');
    assert.equal(finishEvents.length, 1);
    assert.equal(finishEvents[0][2], false);
    assert.equal(reserve.id, 99402);
});

test('再開 session の2回の上流再接続で start 通知と transport gap を各2回以下に保つ', async t => {
    const stub = new MirakurunRecordingStub([
        sendThenReset(12, 0, { conn: 1, delayMs: 20 }),
        sendThenReset(12, 0, { conn: 2, delayMs: 20 }),
        sendAndHold(20, { conn: 3 }),
    ]);
    const harness = new RecorderHarness(stub, { recording: { reconnectEnabled: true } });
    await harness.start();
    t.after(() => harness.cleanup());

    const reserve = createReserve(99404, Date.now() + 10_000);
    reserve.programId = 12345004;
    const tempFile = `${harness.tempDir}/resume-c2.ts`;
    await fs.writeFile(tempFile, Buffer.alloc(188, 0x47));
    const recorded = { id: 54, reserveId: reserve.id, isRecording: true, videoFiles: [], dropLogFileId: null };
    const videoFile = { id: 76, parentDirectoryName: 'tmp', filePath: 'resume-c2.ts', size: 188 };
    const session = {
        id: 87,
        reserveId: reserve.id,
        recordedId: recorded.id,
        state: 'RECORDING',
        resultStatus: null,
        endReason: null,
    };
    harness.recorded.push(recorded);
    harness.videoFiles.push(videoFile);
    harness.recordingSessions.push(session);
    harness.recorder.config.recordedTmp = harness.tempDir;
    harness.recorder.recordingUtil.movingFromTmp = async () => `${harness.tempDir}/moved.ts`;
    let eventRelayTimerCalls = 0;
    harness.recorder.setEventRelayTimer = () => eventRelayTimerCalls++;
    harness.recorder.setResumeTimer(reserve, true, { session, recorded, videoFile, attempts: [] });

    await waitFor(() => harness.recordingAttempts.length === 3 && harness.recordingAttempts[2].firstDataAt !== null);
    assert.equal(harness.events.start.length, 0);
    assert.equal(eventRelayTimerCalls, 0);
    assert.equal(harness.recorder.sessionTracker.gapCount, 2);
    harness.recordingStreamCreator.closeStream(harness.recorder.stream, 'scheduled-end');
    await waitFor(() => harness.events.finish.length === 1);
    assert.equal(recorded.transportGapCount, 2);
});

test('復帰 attempt の prepRecord が再試行を諦めると Recorded を確定して tmp から移動する', async t => {
    const stub = new MirakurunRecordingStub([]);
    const harness = new RecorderHarness(stub, {
        recording: { errorFastRetryCount: 0, errorRetryCount: 0, reconnectEnabled: true },
    });
    await harness.start();
    t.after(() => harness.cleanup());

    const reserve = createReserve(99403, Date.now() + 10_000);
    const tempFile = `${harness.tempDir}/resume.ts`;
    await fs.writeFile(tempFile, Buffer.alloc(188, 0x47));
    const recorded = {
        id: 55,
        reserveId: reserve.id,
        isRecording: true,
        videoFiles: [],
        recordingStatus: null,
        endReason: null,
        dropLogFileId: null,
    };
    harness.recorded.push(recorded);
    harness.videoFiles.push({ id: 77, parentDirectoryName: 'tmp', filePath: 'resume.ts', size: 188 });
    const session = {
        id: 88,
        reserveId: reserve.id,
        recordedId: recorded.id,
        state: 'RECORDING',
        resultStatus: null,
        endReason: null,
    };
    harness.recordingSessions.push(session);
    let moved = false;
    harness.recorder.config.recordedTmp = harness.tempDir;
    harness.recorder.streamCreator.create = async () => {
        throw new Error('reconnect unavailable');
    };
    harness.recorder.recordingUtil.movingFromTmp = async () => {
        moved = true;
        return `${harness.tempDir}/moved.ts`;
    };
    harness.recorder.recordingEvent.emitPrepRecordingFailed = () => {};
    harness.recorder.setResumeTimer(reserve, true, {
        session,
        recorded,
        videoFile: harness.videoFiles[0],
        attempts: [],
    });

    await waitFor(() => session.state === 'FINISHED');
    assert.equal(recorded.isRecording, false);
    assert.equal(moved, true);
    assert.equal(recorded.recordingStatus, 'partial');
    assert.equal(session.resultStatus, 'partial');
});

function createReserve(id, endAt) {
    const now = Date.now();
    return {
        id,
        programId: null,
        channelId: 12345,
        channelType: 'GR',
        channel: 'test',
        startAt: now,
        endAt,
        isTimeSpecified: true,
        isConflict: false,
        isFollowingSchedule: false,
        isEventRelay: false,
        allowEndLack: false,
        isSkip: false,
        isOverlap: false,
        name: null,
        halfWidthName: null,
    };
}


test('continuation index protects primary TS at startup even if endReason is stale; DB failure also preserves it',async t=>{
    const os=require('node:os'),path=require('node:path');
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'epg-cont-startup-'));
    t.after(()=>fs.rm(dir,{recursive:true,force:true}));
    const primary=path.join(dir,'original.ts'),original=Buffer.alloc(189,0x47);
    await fs.writeFile(primary,original);
    for(const dbFailure of [false,true]){
        const manager=Object.create(RecordingManageModel.prototype);
        const now=Date.now(),reserve={id:99,ruleId:null,startAt:now-1000,endAt:now+10000};
        const recorded={id:11,reserveId:99,isRecording:true,endReason:null,videoFiles:[{id:22,parentDirectoryName:'tmp',filePath:'original.ts'}]};
        const session={id:44,recordedId:11,reserveId:99,state:'RECORDING'};
        manager.log={system:{info(){},warn(){},error(){},fatal(){}}};
        manager.config={recorded:[],recordedTmp:dir,recording:{},timeSpecifiedStartMargin:0,timeSpecifiedEndMargin:0};
        manager.recordingSessionDB={deleteOrphanSessionsBefore:async()=>0,findByState:async state=>state==='RECORDING'?[session]:[],
            updateSession:async(_id,values)=>Object.assign(session,values),findAttemptsBySessionId:async()=>[]};
        manager.recordedDB={findId:async()=>recorded,findAll:async()=>[[recorded],1],
            findRecordingContinuation:async()=>{if(dbFailure)throw Error('DB offline');return {state:'planned'};},
            removeRecording:async()=>{recorded.isRecording=false;},
            updateRecordingResult:async(_id,values)=>Object.assign(recorded,values)};
        manager.reserveDB={findId:async()=>reserve};
        manager.provider=async()=>assert.fail('no primary resume');
        manager.recordingUtil={movingFromTmp:async()=>assert.fail('no move'),updateVideoFileSize:async()=>assert.fail('no postprocess')};
        manager.recordingEvent={emitFinishRecording:()=>assert.fail('no finish postprocess')};
        manager.recordingIndex={};
        await manager.cleanup();
        assert.deepEqual(await fs.readFile(primary),original);
        assert.equal(recorded.isRecording,dbFailure);
        assert.equal(recorded.endReason,dbFailure?null:'storage-segmented');
        assert.equal(session.state,dbFailure?'RECORDING':'FINISHED');
    }
});
