'use strict';

const assert = require('node:assert/strict');
const { PassThrough, Readable, Writable } = require('node:stream');
const test = require('node:test');
const RecordingSink = require('../../dist/model/operator/recording/RecordingSink').default;
const RecordingUpstreamSession = require('../../dist/model/operator/recording/RecordingUpstreamSession').default;
const endPolicy = require('../../dist/model/operator/recording/RecordingStreamEndPolicy');

const packets = (count, connection = 1) => {
    const data = Buffer.alloc(count * 188, 0xff);
    for (let i = 0; i < count; i++) {
        const packet = data.subarray(i * 188, (i + 1) * 188);
        packet[0] = 0x47;
        packet[1] = 0x01;
        packet[2] = 0x00;
        packet[3] = 0x10 | (i & 0x0f);
        packet.writeUInt32BE(connection, 4);
        packet.writeUInt32BE(i, 8);
    }
    return data;
};

const makeOptions = (overrides = {}) => ({
    creator: {
        getCloseReason: () => null,
        closeStream: (source, reason) => {
            source.closeReason = reason;
            source.destroy();
        },
        reconnect: async () => { throw new Error('unexpected reconnect'); },
    },
    reserve: { id: 1, channelId: 200001 },
    sink: null,
    deadline: () => Date.now() + 60_000,
    managedEnd: true,
    reconnectEnabled: true,
    isCurrent: () => true,
    boundaryDecided: () => false,
    onAttemptStart: async () => {},
    onAttemptEnd: async () => {},
    onChunk: () => {},
    onFirstData: async () => {},
    onReconnectState: () => {},
    onGapStart: () => {},
    onGapEnd: () => {},
    onWriteError: () => {},
    ...overrides,
});

test('再接続では部分 TS を捨て、同じ sink に complete packet だけ追記する', async () => {
    const originalBackoff = [...endPolicy.BACKOFF_MS];
    endPolicy.BACKOFF_MS[0] = 1;
    endPolicy.BACKOFF_MS[1] = 1;
    const file = new PassThrough();
    const saved = [];
    file.on('data', chunk => saved.push(chunk));
    const sink = new RecordingSink(file, new PassThrough());
    const first = new PassThrough();
    const second = Readable.from([packets(3, 2)]);
    second.closeReason = 'scheduled-end';
    const attemptOffsets = [];
    let connects = 0;
    const creator = {
        getCloseReason: source => source.closeReason ?? null,
        closeStream: (source, reason) => {
            source.closeReason = reason;
            source.destroy();
        },
        reconnect: async () => {
            connects++;
            return second;
        },
    };
    const session = new RecordingUpstreamSession(
        makeOptions({
            creator,
            sink,
            deadline: () => Date.now() + 15,
            onAttemptStart: async offset => attemptOffsets.push(offset),
        }),
    );
    const running = session.run(first);
    first.write(Buffer.concat([packets(3), Buffer.alloc(73, 0x47)]));
    const error = Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
    setImmediate(() => first.destroy(error));
    const decision = await running;
    await sink.finish();
    endPolicy.BACKOFF_MS.splice(0, endPolicy.BACKOFF_MS.length, ...originalBackoff);

    const output = Buffer.concat(saved);
    assert.equal(decision, 'scheduled-end');
    assert.equal(connects, 1);
    assert.deepEqual(attemptOffsets, [3 * 188]);
    assert.equal(output.length, 6 * 188);
    assert.equal(output.length % 188, 0);
    for (let offset = 0; offset < output.length; offset += 188) assert.equal(output[offset], 0x47);
    assert.equal(output.readUInt32BE(3 * 188 + 4), 2);
});

test('遅い write先が backpressure を返すと source pause し drain 後に resume する', async t => {
    const count = 2000;
    let writtenBytes = 0;
    const slowFile = new Writable({
        highWaterMark: 1,
        write(chunk, encoding, callback) {
            writtenBytes += chunk.length;
            setTimeout(callback, 1);
        },
    });
    const sink = new RecordingSink(slowFile, new PassThrough({ highWaterMark: 1024 }));
    const source = Readable.from(
        (async function* () {
            for (let i = 0; i < count / 5; i++) yield packets(5);
        })(),
    );
    let pauseCount = 0;
    let resumeCount = 0;
    const originalPause = source.pause.bind(source);
    const originalResume = source.resume.bind(source);
    source.pause = () => { pauseCount++; return originalPause(); };
    source.resume = () => { resumeCount++; return originalResume(); };
    const session = new RecordingUpstreamSession(
        makeOptions({
            sink,
            reconnectEnabled: false,
            deadline: () => Date.now() + 60_000,
        }),
    );
    const running = session.run(source);
    const highWaterMarks = { source: 0, passThrough: 0, file: 0 };
    const sampler = setInterval(() => {
        highWaterMarks.source = Math.max(highWaterMarks.source, source.readableLength);
        highWaterMarks.passThrough = Math.max(highWaterMarks.passThrough, sink.passThrough.writableLength);
        highWaterMarks.file = Math.max(highWaterMarks.file, slowFile.writableLength);
    }, 1);
    const decision = await running;
    clearInterval(sampler);
    await sink.finish();

    assert.equal(decision, 'stream-ended');
    assert.ok(pauseCount > 0, `source pause calls=${pauseCount}`);
    assert.ok(resumeCount > 1, `source resume calls=${resumeCount}`);
    assert.equal(writtenBytes, count * 188);
    assert.ok(highWaterMarks.source <= 20 * 1024, `source queued ${highWaterMarks.source} bytes`);
    assert.ok(highWaterMarks.passThrough <= 2 * 1024, `sink queued ${highWaterMarks.passThrough} bytes`);
    t.diagnostic(JSON.stringify({ writtenBytes, highWaterMarks, pauseCount, resumeCount }));
});

const { pat: patPkt, pmt: pmtPkt, sdt: sdtPkt } = require('../support/ts-identity-fixture');
const pidOf = (buffer, index) => ((buffer[index * 188 + 1] & 0x1f) << 8) | buffer[index * 188 + 2];

const runSwitchScenario = async (secondBackend, secondBytes) => {
    const originalBackoff = [...endPolicy.BACKOFF_MS];
    endPolicy.BACKOFF_MS[0] = 1;
    endPolicy.BACKOFF_MS[1] = 1;
    const file = new PassThrough();
    const saved = [];
    file.on('data', chunk => saved.push(chunk));
    const sink = new RecordingSink(file, new PassThrough());
    const first = new PassThrough();
    first.backend = 'default';
    const second = Readable.from([secondBytes]);
    second.backend = secondBackend;
    second.closeReason = 'scheduled-end';
    const infos = [];
    const creator = {
        getCloseReason: source => source.closeReason ?? null,
        getStreamBackend: source => (source.backend === undefined ? null : { backendId: source.backend, failoverReason: null }),
        closeStream: (source, reason) => {
            source.closeReason = reason;
            source.destroy();
        },
        reconnect: async () => second,
    };
    const session = new RecordingUpstreamSession(
        makeOptions({
            creator,
            sink,
            deadline: () => Date.now() + 15,
            onFirstData: async (stream, info) => infos.push(info),
        }),
    );
    const running = session.run(first);
    first.write(packets(3, 1));
    const error = Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
    setImmediate(() => first.destroy(error));
    const decision = await running;
    await sink.finish();
    endPolicy.BACKOFF_MS.splice(0, endPolicy.BACKOFF_MS.length, ...originalBackoff);
    return { decision, output: Buffer.concat(saved), infos };
};

test('バックエンドを切り替えた再接続は PAT/PMT がそろうまで書かず、そろった所から書き、切替理由を初回データ情報に渡す', async () => {
    const after = Buffer.concat([packets(2, 2), patPkt(), pmtPkt(), sdtPkt(), packets(1, 2)]);
    const { decision, output, infos } = await runSwitchScenario('standby', after);

    assert.equal(decision, 'scheduled-end');
    // 最初の上流 3 packet + 切替後は PAT・PMT・末尾の 1 packet だけ (PAT より前の 2 packet は書かない)
    assert.equal(output.length, 7 * 188);
    assert.equal(output.length % 188, 0);
    assert.deepEqual([0, 1, 2].map(i => pidOf(output, i)), [0x100, 0x100, 0x100]);
    assert.equal(pidOf(output, 3), 0x0000);
    assert.equal(pidOf(output, 4), 0x0100);
    assert.deepEqual(infos.map(info => info.backendId), ['default', 'standby']);
    assert.equal(infos[0].failoverReason, null);
    assert.equal(infos[1].failoverReason, 'default: ECONNRESET');
});

test('同じバックエンドへの再接続は従来どおり門を通さずに書く', async () => {
    const after = Buffer.concat([packets(2, 2), patPkt(), pmtPkt(), sdtPkt(), packets(1, 2)]);
    const { output, infos } = await runSwitchScenario('default', after);

    assert.equal(output.length, (3 + 6) * 188);
    assert.deepEqual(infos.map(info => info.backendId), ['default', 'default']);
    assert.equal(infos[1].failoverReason, null);
});

test('予備系の初回取得もネットワーク照合なしではファイルに書かない', async () => {
    const file = new PassThrough();
    const saved = [];
    file.on('data', chunk => saved.push(chunk));
    const sink = new RecordingSink(file, new PassThrough());
    const source = Readable.from([Buffer.concat([patPkt(), pmtPkt(), sdtPkt(99)])]);
    source.backend = 'standby';
    source.closeReason = 'scheduled-end';
    const attempts = [], infos = [];
    const session = new RecordingUpstreamSession(makeOptions({
        sink,
        creator: { getCloseReason: s => s.closeReason, getStreamBackend: s => ({backendId:s.backend, failoverReason:'default: unavailable'}) },
        onAttemptEnd: async (reason, err) => attempts.push([reason, err?.code]),
        onFirstData: async (_source, info) => infos.push(info),
    }));
    await session.run(source);
    await sink.finish();
    assert.equal(Buffer.concat(saved).length, 0);
    assert.deepEqual(infos, []);
    assert.deepEqual(attempts, [['scheduled-end', 'BACKEND_IDENTITY_UNVERIFIED']]);
});

test('未検証の予備系が再接続されても照合を省略しない', async () => {
    const originalBackoff = [...endPolicy.BACKOFF_MS];
    endPolicy.BACKOFF_MS.fill(1);
    const file = new PassThrough(), saved = [];
    file.on('data', chunk => saved.push(chunk));
    const sink = new RecordingSink(file, new PassThrough());
    const initial = Readable.from([packets(3)]);
    initial.backend = 'default';
    const wrong = () => {
        const s = Readable.from([Buffer.concat([patPkt(), pmtPkt(), sdtPkt(99)])]);
        s.backend = 'standby';
        return s;
    };
    const good = Readable.from([Buffer.concat([patPkt(), pmtPkt(), sdtPkt(), packets(1, 7)])]);
    good.backend = 'standby';
    good.closeReason = 'scheduled-end';
    const candidates = [wrong(), wrong(), good], infos = [], failures = [];
    const creator = {
        getCloseReason: s => s.closeReason ?? null,
        getStreamBackend: s => ({backendId:s.backend, failoverReason:null}),
        closeStream: (s,reason) => {s.closeReason=reason;s.destroy();},
        reconnect: async () => candidates.shift(),
    };
    try {
        const session = new RecordingUpstreamSession(makeOptions({
            sink, creator, onAttemptEnd: async (_reason, err) => {if (err) failures.push(err.code);},
            onFirstData: async (_source, info) => infos.push(info.backendId),
        }));
        assert.equal(await session.run(initial), 'scheduled-end');
        await sink.finish();
        assert.deepEqual(infos, ['default','standby']);
        assert.deepEqual(failures, ['BACKEND_IDENTITY_UNVERIFIED','BACKEND_IDENTITY_UNVERIFIED']);
        assert.equal(Buffer.concat(saved).length, 7*188);
    } finally {
        endPolicy.BACKOFF_MS.splice(0, endPolicy.BACKOFF_MS.length, ...originalBackoff);
    }
});

test('無応答の再接続は録画期限で中断し、遅延応答を破棄する', async () => {
    const originalBackoff = [...endPolicy.BACKOFF_MS];
    endPolicy.BACKOFF_MS.fill(1);
    const sink = new RecordingSink(new PassThrough(), new PassThrough());
    const initial = Readable.from([packets(3)]);
    let finish, signal;
    let deadline = Date.now()+1000;
    const attempts = [];
    const late = new PassThrough();
    const creator = {
        getCloseReason: s=>s.closeReason??null,
        closeStream: (s, reason)=>{ s.closeReason=reason; s.destroy(); },
        reconnect: async (_reserve, s)=>{
            signal=s;
            deadline=Date.now()+20;
            return new Promise(resolve=>{finish=resolve;});
        },
    };
    try {
        const session = new RecordingUpstreamSession(makeOptions({
            creator,sink,deadline:()=>deadline,
            onAttemptEnd:async(reason,err)=>attempts.push([reason,err?.message]),
        }));
        assert.equal(await session.run(initial),'scheduled-end');
        assert.equal(signal.aborted,true);
        assert.equal(attempts.at(-1)[0],'scheduled-end');
        finish(late);
        await new Promise(resolve=>setImmediate(resolve));
        assert.equal(late.destroyed,true);
        assert.equal(late.closeReason,'obsolete');
        await sink.finish();
    } finally {
        endPolicy.BACKOFF_MS.splice(0,endPolicy.BACKOFF_MS.length,...originalBackoff);
    }
});

test('再接続中の期限延長を最新値で判断する', async () => {
    const originalBackoff = [...endPolicy.BACKOFF_MS];
    endPolicy.BACKOFF_MS.fill(1);
    const sink = new RecordingSink(new PassThrough(),new PassThrough());
    let deadline=Date.now()+2000;
    const initial=Readable.from([packets(3)]);
    const later=Readable.from([packets(3,2)]);
    later.closeReason='scheduled-end';
    const creator={
        getCloseReason:s=>s.closeReason??null,
        closeStream:(s,reason)=>{s.closeReason=reason;s.destroy();},
        reconnect:async()=>{
            deadline=Date.now()+30;
            await new Promise(resolve=>setTimeout(()=>{deadline=Date.now()+1000;resolve();},10));
            await new Promise(resolve=>setTimeout(resolve,120));
            return later;
        },
    };
    try {
        const session=new RecordingUpstreamSession(makeOptions({creator,sink,deadline:()=>deadline}));
        assert.equal(await session.run(initial),'scheduled-end');
        await sink.finish();
        assert.equal(sink.getBytesWritten(),6*188);
    } finally {
        endPolicy.BACKOFF_MS.splice(0,endPolicy.BACKOFF_MS.length,...originalBackoff);
    }
});

test('初回TS後に接続だけが残る場合は無データ監視から再接続する',async()=>{
    const sink=new RecordingSink(new PassThrough(),new PassThrough());
    const initial=new PassThrough(),next=Readable.from([packets(3,2)]);
    next.closeReason='scheduled-end';
    const reasons=[],attempts=[];
    const creator={
        getCloseReason:s=>s.closeReason??null,
        markClose:(s,r)=>{s.closeReason=r;},
        closeStream:(s,r)=>{s.closeReason=r;s.destroy();},
        reconnect:async()=>next,
    };
    const config={...endPolicy.resolveRecordingReconnectConfig({}),initialDelayMs:1,maxDelayMs:1,jitterPercent:0,silenceTimeoutMs:15};
    const session=new RecordingUpstreamSession(makeOptions({creator,sink,reconnectConfig:config,onGapStart:r=>reasons.push(r),
        onAttemptEnd:async(r,e)=>attempts.push([r,e?.code])}));
    const pending=session.run(initial);initial.write(packets(3));
    assert.equal(await pending,'scheduled-end');
    await sink.finish();
    assert.deepEqual(reasons,['STREAM_SILENCE_TIMEOUT']);
    assert.deepEqual(attempts[0],['reconnect-no-data','STREAM_SILENCE_TIMEOUT']);
    assert.equal(sink.getBytesWritten(),6*188);
});
test('DB初回登録待ちを上流無データ障害と誤認しない',async()=>{
    const sink=new RecordingSink(new PassThrough(),new PassThrough());
    const initial=new PassThrough();
    let connections=0;
    const creator={getCloseReason:s=>s.closeReason??null,markClose:(s,r)=>{s.closeReason=r;},
        closeStream:(s,r)=>{s.closeReason=r;s.destroy();},reconnect:async()=>{connections++;throw Error('unexpected');}};
    const session=new RecordingUpstreamSession(makeOptions({creator,sink,
        reconnectConfig:{...endPolicy.resolveRecordingReconnectConfig({}),silenceTimeoutMs:5},
        onFirstData:async()=>{await new Promise(r=>setTimeout(r,30));initial.closeReason='scheduled-end';initial.end();}}));
    const pending=session.run(initial);initial.write(packets(3));
    assert.equal(await pending,'scheduled-end');
    await sink.finish();assert.equal(connections,0);
});
test('永続的な書込み背圧は上流再接続ではなくwrite-errorとして扱う',async()=>{
    const file=new Writable({highWaterMark:1,write(){}});
    const sink=new RecordingSink(file,new PassThrough({highWaterMark:188}));
    const initial=new PassThrough();
    const errors=[];
    const creator={getCloseReason:s=>s.closeReason??null,markClose:(s,r)=>{s.closeReason=r;},
        closeStream:(s,r)=>{s.closeReason=r;s.destroy();},reconnect:async()=>assert.fail('no upstream reconnect')};
    const session=new RecordingUpstreamSession(makeOptions({creator,sink,
        reconnectConfig:{...endPolicy.resolveRecordingReconnectConfig({}),silenceTimeoutMs:5,backpressureTimeoutMs:20},
        onWriteError:e=>errors.push(e.code)}));
    const pending=session.run(initial);
    for(let i=0;i<10;i++) initial.write(packets(30));
    assert.equal(await pending,'ignore');
    assert.deepEqual(errors,['STORAGE_WRITE_STALLED']);
    initial.destroy();file.destroy();sink.passThrough.destroy();
});

test('quality reconnect waits for DB registration and writes both connections',async()=>{
    const sink=new RecordingSink(new Writable({write(_chunk,_encoding,callback){callback();}}),new PassThrough());
    const initial=new PassThrough(),next=Readable.from([packets(3,2)]);
    next.closeReason='scheduled-end';
    const reasons=[],attempts=[];
    let registered=false;
    const creator={getCloseReason:s=>s.closeReason??null,markClose:(s,r)=>{s.closeReason=r;},
        closeStream:(s,r)=>{s.closeReason=r;s.destroy();},reconnect:async()=>{assert.ok(registered);return next;}};
    const session=new RecordingUpstreamSession(makeOptions({creator,sink,
        reconnectConfig:{...endPolicy.resolveRecordingReconnectConfig({}),initialDelayMs:1,maxDelayMs:1,jitterPercent:0,qualityErrorPercent:50},
        onFirstData:async()=>{await new Promise(r=>setTimeout(r,10));registered=true;},
        onGapStart:r=>reasons.push(r),onAttemptEnd:async(r,e)=>attempts.push([r,e?.code])}));
    const bad=packets(16384);
    for(let i=0;i<bad.length;i+=188)bad[i+1]|=128;
    const run=session.run(initial);initial.write(bad);
    assert.equal(await run,'scheduled-end');
    await sink.finish();
    assert.deepEqual(reasons,['STREAM_QUALITY_DEGRADED']);
    assert.deepEqual(attempts[0],['quality-degraded','STREAM_QUALITY_DEGRADED']);
    assert.equal(sink.getBytesWritten(),bad.length+3*188);
});
test('bad TS during persistent backpressure triggers storage failure instead of upstream quality reconnect',async()=>{
    const file=new Writable({highWaterMark:1,write(){}});
    const sink=new RecordingSink(file,new PassThrough({highWaterMark:188}));
    const initial=new PassThrough(),errors=[];
    const creator={getCloseReason:s=>s.closeReason??null,markClose:(s,r)=>{s.closeReason=r;},
        closeStream:(s,r)=>{s.closeReason=r;s.destroy();},reconnect:async()=>assert.fail('storage failure must not cause quality reconnect')};
    const session=new RecordingUpstreamSession(makeOptions({creator,sink,
        reconnectConfig:{...endPolicy.resolveRecordingReconnectConfig({}),qualityErrorPercent:50,backpressureTimeoutMs:20},
        onWriteError:e=>errors.push(e.code)}));
    const bad=packets(16384);
    for(let i=0;i<bad.length;i+=188)bad[i+1]|=128;
    const run=session.run(initial);initial.write(bad);
    assert.equal(await run,'ignore');
    assert.deepEqual(errors,['STORAGE_WRITE_STALLED']);
    initial.destroy();file.destroy();sink.passThrough.destroy();
});
