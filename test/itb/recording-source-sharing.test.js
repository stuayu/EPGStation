'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const test = require('node:test');
const { MirakurunRecordingStub, sendThenReset, sendAndHold, sendContinuous, status } = require('../support/MirakurunRecordingStub');
const { RecorderHarness } = require('../support/RecorderHarness');

const makeReserve = id => {
    const startAt = Date.now();
    return {
        id,
        programId: null,
        channelId: 12345,
        channelType: 'GR',
        channel: 'test',
        startAt,
        endAt: startAt + 2500,
        isTimeSpecified: true,
        isConflict: false,
        isFollowingSchedule: false,
        isEventRelay: false,
        allowEndLack: false,
        isSkip: false,
        isOverlap: false,
        name: `reserve-${id}`,
        halfWidthName: `reserve-${id}`,
    };
};

const waitFor = async (predicate, timeoutMs = 8000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (predicate()) return;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('timed out waiting for shared recording streams');
};

test('有効時は A/B が1接続を共有し、上流切断後に両方が partial で再接続する', async t => {
    const stub = new MirakurunRecordingStub([
        sendThenReset(20, 73, { conn: 1, delayMs: 100 }),
        sendContinuous(10, { conn: 2, intervalMs: 25 }),
    ]);
    const harness = new RecorderHarness(stub, {
        recording: { shareUpstreamStream: true, reconnectEnabled: true, firstDataTimeoutMs: 1000 },
    });
    await harness.start();
    t.after(() => harness.cleanup());

    const recorderB = harness.createRecorder();
    harness.recorder.setTimer(makeReserve(99201), true);
    recorderB.setTimer(makeReserve(99202), true);
    await waitFor(() => harness.events.finish.length === 2);

    const streamRequests = stub.requests.filter(request => request.url.includes('/stream'));
    assert.equal(streamRequests.length, 2, '初回と再接続で Mirakurun 要求は各1本');
    assert.equal(harness.recorded.length, 2);
    assert.deepEqual(harness.recordingSessions.map(session => session.resultStatus).sort(), ['partial', 'partial']);

    const files = (await fs.readdir(harness.tempDir)).filter(file => file.endsWith('.ts')).sort();
    assert.equal(files.length, 2);
    const sizes = [];
    for (const fileName of files) {
        const data = await fs.readFile(`${harness.tempDir}/${fileName}`);
        sizes.push(data.length);
        assert.ok(data.length > 0);
        assert.equal(data.length % 188, 0);
        for (let offset = 0; offset < data.length; offset += 188) assert.equal(data[offset], 0x47);
        assert.ok(Array.from({ length: data.length / 188 }, (_, i) => data.readUInt32BE(i * 188 + 4)).includes(2), '両ファイルに再接続後の packet がある');
    }
    const gaps = harness.recordingSessions.map(session => {
        const attempts = harness.recordingAttempts.filter(attempt => attempt.sessionId === session.id);
        assert.equal(attempts.length, 2);
        assert.equal(attempts[0].errorCode, 'ECONNRESET');
        assert.equal(typeof attempts[1].firstDataAt, 'number', '再接続で両予約とも実データを受信する');
        assert.ok(attempts[1].bytesReceived > 0);
        return attempts[1].firstDataAt - attempts[0].endedAt;
    });
    assert.ok(gaps.every(gap => gap >= 0));
    t.diagnostic(
        JSON.stringify({ requests: streamRequests.length, sizes, mod188: sizes.map(size => size % 188), gapMs: gaps }),
    );
});

test('未指定 (既定 true) は同じチャンネルの予約で上流接続を共有する', async t => {
    const stub = new MirakurunRecordingStub([sendAndHold(5), sendAndHold(5)]);
    const harness = new RecorderHarness(stub);
    await harness.start();
    harness.recorder.cancel = async () => {};
    t.after(() => harness.cleanup());
    const reserves = [makeReserve(99211), makeReserve(99212)];
    const streams = await Promise.all(
        reserves.map(reserve => harness.recordingStreamCreator.create(reserve, new AbortController().signal)),
    );
    await waitFor(() => stub.requests.filter(request => request.url.includes('/stream')).length === 1);
    assert.equal(stub.requests.filter(request => request.url.includes('/stream')).length, 1);
    streams.forEach(stream => harness.recordingStreamCreator.closeStream(stream, 'scheduled-end'));
});

test('shareUpstreamStream=false は同じチャンネルでも予約ごとに接続する', async t => {
    const stub = new MirakurunRecordingStub([sendAndHold(5), sendAndHold(5)]);
    const harness = new RecorderHarness(stub, { recording: { shareUpstreamStream: false } });
    await harness.start();
    harness.recorder.cancel = async () => {};
    t.after(() => harness.cleanup());
    const reserves = [makeReserve(99213), makeReserve(99214)];
    const streams = await Promise.all(
        reserves.map(reserve => harness.recordingStreamCreator.create(reserve, new AbortController().signal)),
    );
    await waitFor(() => stub.requests.filter(request => request.url.includes('/stream')).length === 2);
    assert.equal(stub.requests.filter(request => request.url.includes('/stream')).length, 2);
    streams.forEach(stream => harness.recordingStreamCreator.closeStream(stream, 'scheduled-end'));
});

test('全サービス予約はサービス ID が異なっても同じ priority なら物理チャンネル上流を共有する', async t => {
    const stub = new MirakurunRecordingStub([sendAndHold(5)]);
    const harness = new RecorderHarness(stub, { recording: { shareUpstreamStream: true } });
    await harness.start();
    harness.recorder.cancel = async () => {};
    t.after(() => harness.cleanup());
    const reserves = [
        { ...makeReserve(99231), channelId: 12345, recordAllServices: true, priority: 3 },
        { ...makeReserve(99232), channelId: 12346, recordAllServices: true, priority: 3 },
    ];
    const streams = await Promise.all(
        reserves.map(reserve => harness.recordingStreamCreator.create(reserve, new AbortController().signal)),
    );
    await waitFor(() => stub.requests.filter(request => request.url.includes('/api/channels/GR/test/stream')).length === 1);
    assert.equal(stub.requests.filter(request => request.url.includes('/api/channels/GR/test/stream')).length, 1);
    streams.forEach(stream => harness.recordingStreamCreator.closeStream(stream, 'scheduled-end'));
});

test('全サービス取得の 404 縮退はサービス単位の上流を共有する', async t => {
    const stub = new MirakurunRecordingStub([status(404), sendAndHold(5)]);
    const harness = new RecorderHarness(stub, { recording: { shareUpstreamStream: true } });
    await harness.start();
    harness.recorder.cancel = async () => {};
    t.after(() => harness.cleanup());
    const reserves = [
        { ...makeReserve(99233), channelId: 12345, recordAllServices: true },
        { ...makeReserve(99234), channelId: 12345, recordAllServices: true },
    ];
    const streams = await Promise.all(
        reserves.map(reserve => harness.recordingStreamCreator.create(reserve, new AbortController().signal)),
    );
    await waitFor(() => stub.requests.filter(request => request.url.includes('/stream')).length === 2);
    assert.equal(stub.requests.filter(request => request.url.includes('/api/channels/GR/test/stream')).length, 1);
    assert.equal(stub.requests.filter(request => request.url.includes('/api/services/12345/stream')).length, 1);
    streams.forEach(stream => harness.recordingStreamCreator.closeStream(stream, 'scheduled-end'));
});

test('実チューナー index が 0 始まり連番でなくても planner 用 index を返す', async t => {
    const stub = new MirakurunRecordingStub([sendAndHold(5)]);
    const harness = new RecorderHarness(stub);
    await harness.start();
    t.after(() => harness.cleanup());
    harness.recordingStreamCreator.setTuner([{ index: 7, types: ['GR'] }]);
    harness.recorder.setTimer(makeReserve(99220), true);
    await waitFor(() => harness.events.start.length === 1);
    assert.deepEqual(harness.recordingStreamCreator.getActiveTunerAssignments(), [{ reserveId: 99220, tunerIndex: 7 }]);
    await harness.recorder.cancel(false);
    await waitFor(() => harness.events.finish.length === 1);
});
