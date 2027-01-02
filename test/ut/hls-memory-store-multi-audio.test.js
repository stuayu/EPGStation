'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');

const HLSMemoryStoreModel = require('../../dist/model/service/stream/util/HLSMemoryStoreModel').default;
const Mp4CodecUtil = require('../../dist/model/service/stream/llhls/Mp4CodecUtil').default;

// 複数音声トラック分解モード (映像 'v' + 音声 'a0' / 'a1') のプレイリスト生成を検証する。
// マスタープレイリストの CODECS 属性と「レンディションは LL-HLS にしない」の 2 点が要。

const logger = {
    getLogger: () => ({
        stream: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
        system: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
    }),
};

/** box を組み立てる (size + type + payload) */
function box(type, payload) {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(payload.length + 8, 0);
    header.write(type, 4, 'ascii');

    return Buffer.concat([header, payload]);
}

function trackHeader(type, id) {
    const payload = Buffer.alloc(24);payload.writeUInt32BE(id,12);return box(type,payload);
}

/** avc1 の sample entry を持つ最小の init セグメント (moov) を作る */
function createAvcInit(profile, compatibility, level) {
    // avcC: configurationVersion + profile + compatibility + level
    const avcC = box('avcC', Buffer.from([1, profile, compatibility, level]));
    // sample entry: 8 byte の box ヘッダ + 78 byte の固定領域の後に子 box が並ぶ
    const sampleEntry = box('avc1', Buffer.concat([Buffer.alloc(78), avcC]));
    const stsd = box('stsd', Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 0, 0, 1]), sampleEntry]));

    return box('moov', box('trak', Buffer.concat([trackHeader('tkhd',1),box('mdia',Buffer.concat([trackHeader('mdhd',90000),box('minf',box('stbl',stsd))]))])));
}

/** mp4a の sample entry を持つ最小の init セグメント (moov) を作る */
function createAacInit() {
    const sampleEntry = box('mp4a', Buffer.alloc(78));
    const stsd = box('stsd', Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 0, 0, 1]), sampleEntry]));

    return box('moov', box('trak', Buffer.concat([trackHeader('tkhd',2),box('mdia',Buffer.concat([trackHeader('mdhd',48000),box('minf',box('stbl',stsd))]))])));
}

function createAvcWithAacInit() {
    const avc = createAvcInit(0x64, 0x00, 0x28);
    const aac = createAacInit();
    return box('moov', Buffer.concat([avc.subarray(8), aac.subarray(8)]));
}

function pushSegments(store, streamId, role, segmentNum) {
    for (let i = 0; i < segmentNum; i++) {
        const first = Buffer.from(`${role}-seg${i}-part0`);
        const second = Buffer.from(`${role}-seg${i}-part1`);
        store.addPart(streamId, first, 0.5, true, role);
        store.addPart(streamId, second, 0.5, false, role);
        store.addSegment(streamId, Buffer.concat([first, second]), 1, role);
    }
}

function createMultiTrackStore(streamId, mode = 'live') {
    const store = new HLSMemoryStoreModel(logger);
    for (const role of ['v', 'a0', 'a1']) {
        store.create(streamId, mode, role);
        store.setInit(streamId, role === 'v' ? createAvcInit(0x64, 0x00, 0x28) : createAacInit(), role);
        pushSegments(store, streamId, role, 3);
    }

    return store;
}

test('avc1 / mp4a の init セグメントから CODECS 用の文字列を読める', () => {
    assert.equal(Mp4CodecUtil.parseCodec(createAvcInit(0x64, 0x00, 0x28)), 'avc1.640028');
    assert.equal(Mp4CodecUtil.parseCodec(createAvcInit(0x42, 0xc0, 0x1f)), 'avc1.42c01f');
    assert.equal(Mp4CodecUtil.parseCodec(createAacInit()), 'mp4a.40.2');
    assert.deepEqual(Mp4CodecUtil.parseCodecs(createAvcWithAacInit()), ['avc1.640028', 'mp4a.40.2']);
});

test('未知・壊れた init セグメントでは null を返す (CODECS を省ける)', () => {
    assert.equal(Mp4CodecUtil.parseCodec(Buffer.alloc(0)), null);
    assert.equal(Mp4CodecUtil.parseCodec(Buffer.from('not a mp4 box at all')), null);
});

test('マスタープレイリストは音声レンディション 2 本と実データ由来の CODECS を含む', () => {
    const store = createMultiTrackStore(5);

    const master = store.getMasterPlaylist(5, [
        { role: 'a0', name: '主音声', isDefault: true },
        { role: 'a1', name: '副音声', isDefault: false },
    ]);

    assert.ok(master.includes('#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="主音声"'));
    assert.ok(master.includes('URI="stream5a0.m3u8"'));
    assert.ok(master.includes('URI="stream5a1.m3u8"'));
    assert.match(master, /NAME="主音声"[^\n]*URI="stream5a0\.m3u8"/u);
    assert.match(master, /NAME="副音声"[^\n]*URI="stream5a1\.m3u8"/u);
    // CODECS が無いと Safari のネイティブ HLS が映像 + 別音声レンディションを再生できない
    assert.ok(master.includes('CODECS="avc1.640028,mp4a.40.2"'), master);
    assert.ok(/#EXT-X-STREAM-INF:BANDWIDTH=[1-9][0-9]*/.test(master), master);
    assert.ok(master.trim().endsWith('stream5v.m3u8'));
});

test('複数音声トラックのレンディションは LL-HLS にしない (PART / PRELOAD-HINT を出さない)', () => {
    const store = createMultiTrackStore(6);

    for (const role of ['v', 'a0', 'a1']) {
        const playlist = store.getPlaylist(6, role);
        assert.ok(playlist.includes('#EXT-X-MAP:URI="stream6' + role + '-init.mp4"'), playlist);
        assert.ok(playlist.includes('stream6' + role + '-0.m4s'), playlist);
        assert.equal(playlist.includes('#EXT-X-PART'), false, playlist);
        assert.equal(playlist.includes('#EXT-X-PRELOAD-HINT'), false, playlist);
        // ライブなので録画済み用の開始位置固定は出さない
        assert.equal(playlist.includes('#EXT-X-START'), false, playlist);
    }
});

test('ライブの複数音声レンディションもTARGETDURATIONを最近整数へ丸める', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(48, 'live', 'v');
    store.setInit(48, createAvcInit(0x64, 0x00, 0x28), 'v');
    store.addSegment(48, Buffer.from('video'), 1.067, 'v');

    assert.match(store.getPlaylist(48, 'v'), /#EXT-X-TARGETDURATION:1\n/);
});

test('単一トラック (role 無し) のライブ配信は従来どおり LL-HLS のまま', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(7, 'live');
    store.setInit(7, createAvcInit(0x64, 0x00, 0x28));
    pushSegments(store, 7, undefined, 3);

    const playlist = store.getPlaylist(7);
    assert.ok(playlist.includes('#EXT-X-PART:'), playlist);
    assert.ok(playlist.includes('#EXT-X-PRELOAD-HINT'), playlist);
});

test('recorded generation boundaries preserve init and reject stale producer callbacks', () => {
    const store = new HLSMemoryStoreModel(logger);
    const before = createAvcWithAacInit();
    const after = Buffer.concat([box('free', Buffer.from('changed')), before]);
    store.create(30, 'recorded');
    store.setInit(30, before);
    assert.equal(store.beginRecordedDiscontinuity(30, after), -1);
    store.addSegment(30, Buffer.from('one'), 1);
    assert.equal(store.beginRecordedDiscontinuity(30, createAvcInit(0x42, 0xc0, 0x1f)), -1);
    assert.equal(store.beginRecordedDiscontinuity(30, after), 1);
    assert.equal(store.beginRecordedDiscontinuity(30, after), -1);
    store.setInit(30, after);
    store.addSegment(30, Buffer.from('stale'), 1);
    store.markEnded(30);
    store.addSegment(30, Buffer.from('two'), 1, undefined, 1);
    const playlist = store.getPlaylist(30);
    assert.match(playlist, /stream30-0\.m4s\n#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI="stream30-init-g1.mp4"\n#EXTINF:1\.00000,\nstream30-1\.m4s/);
    assert.ok(!playlist.includes('#EXT-X-ENDLIST'));
    assert.deepEqual(store.getInitSegment(30), before);
    assert.deepEqual(store.getInitSegment(30, undefined, 1), after);
    assert.equal(store.getInitSegment(30, undefined, 2), null);
    store.markEnded(30, undefined, 1);
    assert.ok(store.getPlaylist(30).includes('#EXT-X-ENDLIST'));
});

test('recorded boundary cannot be added to a live or separate rendition store', () => {
    const store = new HLSMemoryStoreModel(logger);
    const init = createAvcWithAacInit();
    store.create(31, 'live');
    store.setInit(31, init);
    store.addSegment(31, Buffer.from('live'), 1);
    assert.equal(store.beginRecordedDiscontinuity(31, init), -1);
    store.create(32, 'recorded', 'v');
    store.setInit(32, init, 'v');
    store.addSegment(32, Buffer.from('role'), 1, 'v');
    assert.equal(store.beginRecordedDiscontinuity(32, init), -1);
});

test('experimental gate: actual fMP4 boundary must decode all independent video frames', t => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const cp = require('node:child_process');
    const ffmpeg = cp.spawnSync('ffmpeg', ['-version']);
    if (ffmpeg.error) return t.skip('ffmpeg absent');
    const encoders = cp.spawnSync('ffmpeg', ['-encoders'], {encoding:'utf8'});
    if (!encoders.stdout.includes('libx264')) return t.skip('libx264 absent');
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-hls-fragment-'));
    t.after(() => fs.rmSync(d, {recursive:true, force:true}));
    const run = args => {
        const result = cp.spawnSync('ffmpeg', ['-nostdin','-v','error',...args], {encoding:'utf8',timeout:30000});
        assert.equal(result.status,0,result.stderr || String(result.error));
    };
    for (const color of ['red','blue']) {
        const dir = path.join(d,color);
        fs.mkdirSync(dir);
        run(['-f','lavfi','-i','color='+color+':s=160x96:r=25:d=2','-f','lavfi','-i','sine=frequency=440:duration=2',
             '-c:v','libx264','-pix_fmt','yuv420p','-g','25','-bf','0','-sc_threshold','0','-c:a','aac','-shortest',
             '-f','hls','-hls_segment_type','fmp4','-hls_time','1','-hls_list_size','0','-hls_playlist_type','vod',
             '-hls_fmp4_init_filename','init.mp4','-hls_segment_filename',path.join(dir,'seg%d.m4s'),path.join(dir,'index.m3u8')]);
    }
    const store = new HLSMemoryStoreModel(logger);
    store.create(81,'recorded');
    const red = fs.readFileSync(path.join(d,'red/init.mp4'));
    const blue = fs.readFileSync(path.join(d,'blue/init.mp4'));
    store.setInit(81,red);
    const out=path.join(d,'out');
    fs.mkdirSync(out);
    const Timeline = require('../../dist/model/service/stream/llhls/RecordedFragmentTimeline').default;
    const timeline = new Timeline();
    const segments = ['red', 'blue'].flatMap((color, i) => timeline.append(i ? blue : red,
        [0, 1].map(j => fs.readFileSync(path.join(d,color,'seg'+j+'.m4s')))));
    for(let i=0;i<4;i++){
        if(i===2) assert.equal(store.beginRecordedDiscontinuity(81,blue),1);
        const data=segments[i];
        store.addSegment(81,data,1,undefined,i<2?0:1);
        fs.writeFileSync(path.join(out,'stream81-'+i+'.m4s'),data);
    }
    store.markEnded(81,undefined,1);
    fs.writeFileSync(path.join(out,'stream81-init.mp4'),store.getInitSegment(81));
    fs.writeFileSync(path.join(out,'stream81-init-g1.mp4'),store.getInitSegment(81,undefined,1));
    fs.writeFileSync(path.join(out,'index.m3u8'),store.getPlaylist(81));
    const decoded=path.join(d,'decoded.rgb');
    run(['-dts_delta_threshold','0.1','-i',path.join(out,'index.m3u8'),'-map','0:v','-fps_mode','passthrough','-f','rawvideo','-pix_fmt','rgb24',decoded]);
    const b=fs.readFileSync(decoded), frame=160*96*3;
    let redFrames=0, blueFrames=0; for(let i=0;i<b.length;i+=frame){if(b[i]>200)redFrames++;if(b[i+2]>200)blueFrames++;}
    assert.deepEqual([redFrames,blueFrames],[50,50]);
    assert.ok(b[0]>200 && b[b.length-frame+2]>200);
});

test('recorded playlist after trimming a boundary retains discontinuity sequence and map', () => {
    const store = new HLSMemoryStoreModel(logger), init = createAvcWithAacInit();
    store.create(82, 'recorded'); store.setInit(82, init);
    store.addSegment(82, Buffer.from('first'), 1);
    assert.equal(store.beginRecordedDiscontinuity(82, init), 1);
    for (let i=0;i<401;i++) store.addSegment(82, Buffer.from('next'), 1, undefined, 1);
    const playlist=store.getPlaylist(82);
    assert.match(playlist, /#EXT-X-DISCONTINUITY-SEQUENCE:1\n#EXT-X-MAP:URI="stream82-init-g1.mp4"/);
    assert.ok(!playlist.includes('stream82-0.m4s'));
    assert.deepEqual(store.getInitSegment(82), init);
});

test('versioned init HTTP dispatch never falls back to disk', async () => {
    const ServiceServer=require('../../dist/model/service/ServiceServer').default;
    const service=Object.create(ServiceServer.prototype), store=new HLSMemoryStoreModel(logger);
    service.hlsMemoryStore=store;
    const init=createAvcWithAacInit(), nextInit=Buffer.concat([box('free',Buffer.from('new')),init]);
    store.create(83,'recorded'); store.setInit(83,init); store.addSegment(83,Buffer.from('one'),1);
    assert.equal(store.beginRecordedDiscontinuity(83,nextInit),1);
    const call=async filename => {
        let fallback=false, status, body, headers={};
        const res={setHeader(k,v){headers[k]=v;return this;},status(v){status=v;return this;},send(v){body=v;return this;},end(){return this;}};
        await service.serveInMemoryHLSFile({params:{filename}},res,()=>{fallback=true;});
        return {fallback,status,body,headers};
    };
    assert.deepEqual((await call('stream83-init.mp4')).body,init);
    const ok=await call('stream83-init-g1.mp4');
    assert.equal(ok.status,200);assert.deepEqual(ok.body,nextInit);assert.equal(ok.headers['Cache-Control'],'no-store');
    for(const filename of ['stream83-init-g2.mp4','stream99-init-g1.mp4','stream83v-init-g1.mp4','stream83-init-g8.mp4']){
        const bad=await call(filename);assert.equal(bad.status,404);assert.equal(bad.fallback,false);
    }
});

test('recorded boundary rejects matching codec strings with changed track identity, timebase, or sample description', () => {
    const store=new HLSMemoryStoreModel(logger), init=createAvcWithAacInit();
    store.create(84,'recorded');store.setInit(84,init);store.addSegment(84,Buffer.from('one'),1);
    for(const type of ['tkhd','mdhd']){
        const changed=Buffer.from(init), idx=changed.indexOf(type);
        changed.writeUInt32BE(1234,idx+4+12);
        assert.equal(store.beginRecordedDiscontinuity(84,changed),-1);
    }
    const changed=Buffer.from(init), idx=changed.indexOf('avc1');
    changed[idx+15]=1;
    assert.equal(Mp4CodecUtil.parseCodec(changed),Mp4CodecUtil.parseCodec(init));
    assert.equal(store.beginRecordedDiscontinuity(84,changed),-1);
    assert.equal(store.beginRecordedDiscontinuity(84,init),1);
});

// Small AV fixtures exercise exact timestamps without FFmpeg or file IO.
function timelineFixture(rows) {
    const words=(...xs)=>{const b=Buffer.alloc(4*xs.length);xs.forEach((x,i)=>b.writeUInt32BE(x,i*4));return b;};
    const traf=([id,start,duration])=>box('traf',Buffer.concat([
        box('tfhd',words(0x020008,id,duration)),box('tfdt',words(0,start)),box('trun',words(0,1))
    ]));
    return Buffer.concat([box('moof',Buffer.concat([box('mfhd',words(0,1)),...rows.map(traf)])),box('mdat',Buffer.from([1,2]))]);
}
test('AV rebasing uses a common rational shift, does not mutate source bytes or shift one track independently',()=>{
    const Timeline=require('../../dist/model/service/stream/llhls/RecordedFragmentTimeline').default;
    const tl=new Timeline(), init=createAvcWithAacInit();
    const data=timelineFixture([[1,0,2250],[2,0,1201]]), pristine=Buffer.from(data);
    const off1=data.indexOf('tfdt')+8, off2=data.lastIndexOf('tfdt')+8;
    for(let i=0;i<8;i++){
        const [out]=tl.append(init,[data]);
        assert.equal(out.readUInt32BE(off1),2252*i);
        assert.equal(out.readUInt32BE(off2),1201*i);
    }
    assert.deepEqual(data,pristine);
});
test('AV rebasing refuses unsupported time metadata, within-fragment regressions and v0 overflow without advancing state',()=>{
    const Timeline=require('../../dist/model/service/stream/llhls/RecordedFragmentTimeline').default;
    const tl=new Timeline(), init=createAvcInit(0x64,0,0x28);
    const near=timelineFixture([[1,0xfffffff0,32]]), zero=timelineFixture([[1,0,32]]);
    assert.throws(()=>tl.append(init,[Buffer.concat([box('emsg',Buffer.alloc(32)),zero])]),/timeline/);
    assert.throws(()=>tl.append(init,[zero,zero]),/timeline/);
    tl.append(init,[near]);
    const unchanged=Buffer.from(zero);
    assert.throws(()=>tl.append(init,[zero]),/timeline/);
    assert.deepEqual(zero,unchanged);
});
