'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');

const HLSMemoryStoreModel = require('../../dist/model/service/stream/util/HLSMemoryStoreModel').default;

// in-memory HLS ストアの LL-HLS (#EXT-X-PART / ブロッキングプレイリスト要求) 対応を検証する。

const logger = {
    getLogger: () => ({
        stream: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
        system: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
    }),
};

/**
 * パート 2 つで 1 セグメントを構成しながらストアへ流し込む
 * @param store: HLSMemoryStoreModel
 * @param streamId: number
 * @param segmentNum: number 追加するセグメント数
 * @param partDuration: number パート 1 つの継続時間 (秒)
 */
function pushSegments(store, streamId, segmentNum, partDuration = 0.5) {
    for (let i = 0; i < segmentNum; i++) {
        const first = Buffer.from(`seg${i}-part0`);
        const second = Buffer.from(`seg${i}-part1`);
        store.addPart(streamId, first, partDuration, true);
        store.addPart(streamId, second, partDuration, false);
        store.addSegment(streamId, Buffer.concat([first, second]), partDuration * 2);
    }
}

test('プレイリストに LL-HLS のタグ (SERVER-CONTROL / PART-INF / PART / PRELOAD-HINT) が出る', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'live');
    store.setInit(1, Buffer.from('init'));
    pushSegments(store, 1, 3);

    const playlist = store.getPlaylist(1);
    assert.ok(playlist !== null);

    assert.match(playlist, /#EXT-X-VERSION:9/);
    assert.match(playlist, /#EXT-X-SERVER-CONTROL:CAN-BLOCK-RELOAD=YES,PART-HOLD-BACK=1\.500/);
    assert.match(playlist, /#EXT-X-PART-INF:PART-TARGET=0\.500/);
    assert.match(playlist, /#EXT-X-MAP:URI="stream1-init\.mp4"/);
    // 先頭パートだけ INDEPENDENT=YES (キーフレーム始まり)
    assert.match(playlist, /#EXT-X-PART:DURATION=0\.50000,URI="stream1-2\.0\.part\.m4s",INDEPENDENT=YES/);
    assert.match(playlist, /#EXT-X-PART:DURATION=0\.50000,URI="stream1-2\.1\.part\.m4s"\n/);
    // 次に生成されるパートを先行要求させる
    assert.match(playlist, /#EXT-X-PRELOAD-HINT:TYPE=PART,URI="stream1-3\.0\.part\.m4s"/);
    // セグメント自体も従来どおり載る
    assert.match(playlist, /#EXTINF:1\.00000,\nstream1-2\.m4s/);
});

test('ライブの公開窓は 0.534 秒セグメントでも 12 秒以上を含み、最低 6 本を残す', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(40, 'live');
    store.setInit(40, Buffer.from('init'));
    for (let i = 0; i < 40; i++) store.addSegment(40, Buffer.from([i]), 0.534);

    const playlist = store.getPlaylist(40);
    const durations = [...playlist.matchAll(/#EXTINF:([0-9.]+)/g)].map(match => Number(match[1]));
    assert.ok(durations.length >= 6, `segments=${durations.length}`);
    const windowDuration = durations.reduce((sum, duration) => sum + duration, 0);
    assert.ok(windowDuration >= 12, `duration=${windowDuration}`);
});

test('ライブ保持は公開窓に取得猶予を足した時間を確保しつつ上限を守る', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(41, 'live');
    store.setInit(41, Buffer.from('init'));
    for (let i = 0; i < 100; i++) store.addSegment(41, Buffer.alloc(1024, i), 0.534);

    const kept = Array.from({ length: 100 }, (_, i) => store.getSegment(41, i) !== null);
    const keptCount = kept.filter(Boolean).length;
    assert.equal(keptCount, 46, `0.534 秒の公開窓 + 12 秒猶予を保持: kept=${keptCount}`);
    assert.equal(kept[99], true);
});

test('極端に短いライブセグメントでも本数安全上限を越えない', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(44, 'live');
    store.setInit(44, Buffer.from('init'));
    for (let i = 0; i < 100; i++) store.addSegment(44, Buffer.from([i]), 0.1);

    const kept = Array.from({ length: 100 }, (_, i) => store.getSegment(44, i) !== null);
    assert.ok(kept.filter(Boolean).length <= 64);
    assert.equal(kept[99], true);
});

test('長いGOPでも公開窓6本を保持するときは24秒猶予を越えて保持する', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(45, 'live');
    store.setInit(45, Buffer.from('init'));
    for (let i = 0; i < 10; i++) store.addSegment(45, Buffer.from([i]), 5);

    const playlist = store.getPlaylist(45);
    assert.equal((playlist.match(/#EXTINF:/g) ?? []).length, 6);
    assert.equal(store.getSegment(45, 1) !== null, true);
    assert.equal(store.getSegment(45, 0), null);
});

test('ライブ保持は本体とパートを合わせたバイト上限でも古いデータを解放する', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(43, 'live');
    store.setInit(43, Buffer.from('init'));
    // 1個の20 MiB Bufferを共有してバイト予算を検証し、実メモリを膨らませない。
    const part = Buffer.alloc(20 * 1024 * 1024);
    for (let i = 0; i < 10; i++) {
        store.addPart(43, part, 0.5, true);
        store.addPart(43, part, 0.5, false);
        store.addSegment(43, part, 1);
    }

    assert.equal(store.getSegment(43, 0), null);
    assert.notEqual(store.getSegment(43, 9), null);
    assert.equal(store.isPlaylistRequestTooOld(43, 0), true);
});

test('ライブは init と完成した 1 セグメントで再生開始可能になる', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(42, 'live');
    assert.equal(store.isReady(42), false);
    store.setInit(42, Buffer.from('init'));
    assert.equal(store.isReady(42), false);
    store.addSegment(42, Buffer.from('complete'), 0.534);
    assert.equal(store.isReady(42), true);
});

test('ライブのTARGETDURATIONは最大EXTINFを最近整数へ丸める', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(46, 'live');
    store.setInit(46, Buffer.from('init'));
    store.addSegment(46, Buffer.from('one'), 1.067);
    assert.match(store.getPlaylist(46), /#EXT-X-TARGETDURATION:1\n/);

    store.addSegment(46, Buffer.from('two'), 1.5);
    assert.match(store.getPlaylist(46), /#EXT-X-TARGETDURATION:2\n/);

    const recorded = new HLSMemoryStoreModel(logger);
    recorded.create(48, 'recorded');
    recorded.setInit(48, Buffer.from('init'));
    recorded.addSegment(48, Buffer.from('one'), 1.067);
    assert.match(recorded.getPlaylist(48), /#EXT-X-TARGETDURATION:2\n/);
});

test('ライブのTARGETDURATIONは長いセグメントが公開窓から外れても小さくならない', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(47, 'live');
    store.setInit(47, Buffer.from('init'));
    store.addSegment(47, Buffer.from('long'), 2.7);
    for (let i = 0; i < 30; i++) store.addSegment(47, Buffer.from([i]), 1.067);

    const playlist = store.getPlaylist(47);
    assert.doesNotMatch(playlist, /stream47-0\.m4s/);
    assert.match(playlist, /#EXT-X-TARGETDURATION:3\n/);
});

test('先頭の長い不揃いなパートは公開せず、2本目から PART-TARGET を固定する', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'live');
    store.setInit(1, Buffer.from('init'));
    store.addPart(1, Buffer.from('long'), 1.0507, true);
    store.addPart(1, Buffer.from('short'), 0.5005, false);
    store.addSegment(1, Buffer.from('seg0'), 1.5512);

    let playlist = store.getPlaylist(1);
    assert.doesNotMatch(playlist, /PART-INF/);
    assert.doesNotMatch(playlist, /stream1-0\.0\.part/);

    store.addPart(1, Buffer.from('part1-0'), 0.5005, true);
    store.addPart(1, Buffer.from('part1-1'), 0.5005, false);
    store.addSegment(1, Buffer.from('seg1'), 1.001);
    playlist = store.getPlaylist(1);
    assert.match(playlist, /PART-TARGET=0\.501/);
    assert.doesNotMatch(playlist, /stream1-0\.0\.part/);
    assert.match(playlist, /stream1-1\.0\.part/);
});

test('公開済みパートは PART-TARGET の 85% 以上 100% 以下に収まる', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'live');
    store.setInit(1, Buffer.from('init'));
    pushSegments(store, 1, 2, 0.5);
    store.addPart(1, Buffer.from('part2-0'), 0.8, true);
    store.addPart(1, Buffer.from('part2-1'), 0.8, false);
    store.addSegment(1, Buffer.from('seg2'), 1.6);

    const playlist = store.getPlaylist(1);
    const target = Number(/PART-TARGET=([0-9.]+)/.exec(playlist)[1]);
    const durations = [...playlist.matchAll(/#EXT-X-PART:DURATION=([0-9.]+)/g)].map(match => Number(match[1]));
    assert.ok(durations.length > 0);
    assert.ok(durations.every(duration => duration >= target * 0.85 && duration <= target));
    assert.equal(target, 0.5);
    assert.doesNotMatch(playlist, /stream1-2\.0\.part/);
});

test('PART-INF と PRELOAD-HINT は公開パートがあるときだけ出る', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'live');
    store.setInit(1, Buffer.from('init'));
    store.addPart(1, Buffer.from('part0'), 1.05, true);
    store.addSegment(1, Buffer.from('seg0'), 1.05);
    assert.doesNotMatch(store.getPlaylist(1), /PART-INF|PRELOAD-HINT/);

    store.addPart(1, Buffer.from('part1'), 0.5, true);
    store.addSegment(1, Buffer.from('seg1'), 0.5);
    const playlist = store.getPlaylist(1);
    assert.match(playlist, /PART-INF/);
    assert.match(playlist, /PRELOAD-HINT/);
});

test('セグメント確定前でもパートがプレイリストに載る', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'live');
    store.setInit(1, Buffer.from('init'));
    pushSegments(store, 1, 2);

    // 3 セグメント目の 1 パート目だけを追加する (セグメントは未確定)
    store.addPart(1, Buffer.from('pending-part0'), 0.5, true);

    const playlist = store.getPlaylist(1);
    assert.match(playlist, /#EXT-X-PART:DURATION=0\.50000,URI="stream1-2\.0\.part\.m4s",INDEPENDENT=YES/);
    // 未確定セグメントの #EXTINF は出さない
    assert.doesNotMatch(playlist, /stream1-2\.m4s/);
    assert.match(playlist, /#EXT-X-PRELOAD-HINT:TYPE=PART,URI="stream1-2\.1\.part\.m4s"/);
});

test('生成済みのパートは即座に取得できる', async () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'live');
    store.setInit(1, Buffer.from('init'));
    pushSegments(store, 1, 1);

    assert.deepEqual(await store.getPart(1, 0, 0), Buffer.from('seg0-part0'));
    assert.deepEqual(await store.getPart(1, 0, 1), Buffer.from('seg0-part1'));
});

test('未生成のパート (PRELOAD-HINT) は生成されるまで待ってから返す', async () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'live');
    store.setInit(1, Buffer.from('init'));
    pushSegments(store, 1, 1);

    // まだ存在しないセグメント 1 のパート 0 を要求する
    const pending = store.getPart(1, 1, 0);

    let resolved = false;
    pending.then(() => {
        resolved = true;
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(resolved, false, 'パート生成前に解決してはいけない');

    store.addPart(1, Buffer.from('seg1-part0'), 0.5, true);

    assert.deepEqual(await pending, Buffer.from('seg1-part0'));
});

test('ブロッキングプレイリスト要求 (_HLS_msn / _HLS_part) は該当パートが生成されるまで待つ', async () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'live');
    store.setInit(1, Buffer.from('init'));
    pushSegments(store, 1, 2);

    const pending = store.waitForPlaylist(1, { msn: 2, part: 1 });

    let resolved = false;
    pending.then(() => {
        resolved = true;
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(resolved, false);

    // パート 0 だけでは条件を満たさない
    store.addPart(1, Buffer.from('seg2-part0'), 0.5, true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(resolved, false);

    store.addPart(1, Buffer.from('seg2-part1'), 0.5, false);

    const playlist = await pending;
    assert.match(playlist, /#EXT-X-PART:DURATION=0\.50000,URI="stream1-2\.1\.part\.m4s"/);
});

test('_HLS_msn の指定が無ければ待たずに現在のプレイリストを返す', async () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'live');
    store.setInit(1, Buffer.from('init'));
    pushSegments(store, 1, 2);

    const playlist = await store.waitForPlaylist(1, {});
    assert.equal(playlist, store.getPlaylist(1));
});

test('破棄済みのパートを要求しても待たずに null を返す', async () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'live');
    store.setInit(1, Buffer.from('init'));
    // 24 秒の保持時間を越えた先頭セグメントは取得済みなので破棄される
    store.addSegment(1, Buffer.from('seg0'), 1);
    store.getSegment(1, 0);
    pushSegments(store, 1, 30);

    assert.equal(await store.getPart(1, 0, 0), null);
});

test('取得前のセグメントは保持本数を超えても削除しない', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'live');
    store.setInit(1, Buffer.from('init'));
    pushSegments(store, 1, 15);

    // クライアントがまだ何も取得していないため、先頭 seq は保持する
    assert.deepEqual(store.getSegment(1, 0), Buffer.from('seg0-part0seg0-part1'));
});

test('古い msn のブロッキングプレイリスト要求は現在の playlist に置き換えない', async () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'live');
    store.setInit(1, Buffer.from('init'));
    pushSegments(store, 1, 15);

    assert.equal(store.isPlaylistRequestTooOld(1, 0), false);
    store.getSegment(1, 0);
    pushSegments(store, 1, 12);
    assert.equal(store.isPlaylistRequestTooOld(1, 0), true);
    assert.equal(await store.waitForPlaylist(1, { msn: 0, part: 0 }), null);
});

test('delete で待機中の要求を解決してレスポンスが返らなくなるのを防ぐ', async () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'live');
    store.setInit(1, Buffer.from('init'));
    pushSegments(store, 1, 1);

    const pending = store.getPart(1, 1, 0);
    store.delete(1);

    assert.equal(await pending, null);
});

test('recorded モードはライブより多くのセグメントを保持しプレイリストへ載せる', () => {
    const live = new HLSMemoryStoreModel(logger);
    live.create(1, 'live');
    live.setInit(1, Buffer.from('init'));
    pushSegments(live, 1, 30);

    const recorded = new HLSMemoryStoreModel(logger);
    recorded.create(2, 'recorded');
    recorded.setInit(2, Buffer.from('init'));
    pushSegments(recorded, 2, 30);

    const liveCount = (live.getPlaylist(1).match(/#EXTINF:/g) ?? []).length;
    const recordedCount = (recorded.getPlaylist(2).match(/#EXTINF:/g) ?? []).length;

    assert.equal(liveCount, 12);
    // 録画済みは巻き戻しに応えるため保持している 30 セグメントすべてを載せる
    assert.equal(recordedCount, 30);
});

test('recorded モードは再生開始位置をプレイリスト先頭へ固定する', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'recorded');
    store.setInit(1, Buffer.from('init'));
    pushSegments(store, 1, 2);

    assert.match(store.getPlaylist(1), /#EXT-X-START:TIME-OFFSET=0,PRECISE=YES/);
});

// 録画ファイルのエンコードは実時間より数倍速いため、放っておくと再生位置から際限なく先行し、
// 再生位置のセグメントが保持上限から押し出される。そうなると hls.js が
// synchronizeToLiveEdge() でエンコード最新位置へ強制シークしてしまうので、
// 先行量を測ってエンコードを止められるようにしている
test('getAheadSegmentNum はクライアントが取得した位置からの先行セグメント数を返す', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'recorded');
    store.setInit(1, Buffer.from('init'));
    pushSegments(store, 1, 20);

    // まだ 1 つも取得されていなければ先行量は測れない (0 を返す)
    assert.equal(store.getAheadSegmentNum(1), 0);

    // seq 5 まで取得済み → 確定済みの最新は seq 19 なので 14 セグメント先行
    store.getSegment(1, 5);
    assert.equal(store.getAheadSegmentNum(1), 14);

    // さらにエンコードが進めば先行量も増える
    pushSegments(store, 1, 3);
    assert.equal(store.getAheadSegmentNum(1), 17);

    // 追いつけば 0 に戻る
    store.getSegment(1, 22);
    assert.equal(store.getAheadSegmentNum(1), 0);
});

test('live モードは getAheadSegmentNum がパート取得でも更新される (LL-HLS はパート単位で取りに来る)', async () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'live');
    store.setInit(1, Buffer.from('init'));
    pushSegments(store, 1, 10);

    await store.getPart(1, 3, 0);
    assert.equal(store.getAheadSegmentNum(1), 6);
});

// 録画済み (mode === 'recorded') はプレイリストに #EXT-X-PART / #EXT-X-PRELOAD-HINT を出さないため、
// getPart() が呼ばれても lastServedSeq は進めない (getSegment() だけが再生位置を表す)。
// WebKit のネイティブ HLS が LL-HLS のライブ端パートを先取りし、lastServedSeq がライブ端へ
// 跳んでエンコード抑制 (RecordedStreamBaseModel) が効かなくなっていた不具合の対策
// (doc/streaming-refresh.md、doc/changelog-fork.md 2026-09-12 参照)
test('recorded モードは getPart() を呼んでも lastServedSeq (getAheadSegmentNum) を進めない', async () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'recorded');
    store.setInit(1, Buffer.from('init'));
    pushSegments(store, 1, 10);

    assert.equal(store.getAheadSegmentNum(1), 0);
    await store.getPart(1, 3, 0);
    // getPart() だけでは lastServedSeq が未確定 (null) のまま = getAheadSegmentNum は 0
    assert.equal(store.getAheadSegmentNum(1), 0);

    // getSegment() (実際の再生位置) だけが lastServedSeq を進める
    store.getSegment(1, 3);
    assert.equal(store.getAheadSegmentNum(1), 6);

    // その後 getPart() で先の (ライブ端に近い) パートを取得しても lastServedSeq は動かない
    await store.getPart(1, 9, 0);
    assert.equal(store.getAheadSegmentNum(1), 6);
});

test('存在しないセグメント取得では lastServedSeq を更新しない', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'recorded');
    store.setInit(1, Buffer.from('init'));
    pushSegments(store, 1, 20);

    store.getSegment(1, 5);
    assert.equal(store.getAheadSegmentNum(1), 14);
    assert.equal(store.getSegment(1, 99), null);
    assert.equal(store.getAheadSegmentNum(1), 14);
});

test('古いセグメントの再取得では先読み基準を後退させない', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'recorded');
    store.setInit(1, Buffer.from('init'));
    pushSegments(store, 1, 20);

    store.getSegment(1, 10);
    assert.equal(store.getAheadSegmentNum(1), 9);
    store.getSegment(1, 2);
    assert.equal(store.getAheadSegmentNum(1), 9);
});

test('live モードは存在しないパート取得では lastServedSeq を更新しない', async () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'live');
    store.setInit(1, Buffer.from('init'));
    pushSegments(store, 1, 20);

    await store.getPart(1, 5, 0);
    assert.equal(store.getAheadSegmentNum(1), 14);
    assert.equal(await store.getPart(1, 99, 0), null);
    assert.equal(store.getAheadSegmentNum(1), 14);
});

test('存在しないストリームの getAheadSegmentNum は 0', () => {
    const store = new HLSMemoryStoreModel(logger);

    assert.equal(store.getAheadSegmentNum(99), 0);
});

test('addPart を経由しない addSegment はセグメント全体を 1 パートとして扱う', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'live');
    store.setInit(1, Buffer.from('init'));
    store.addSegment(1, Buffer.from('seg0'), 1);
    store.addSegment(1, Buffer.from('seg1'), 1);

    assert.equal(store.isReady(1), true);
    const playlist = store.getPlaylist(1);
    assert.match(playlist, /#EXT-X-PART:DURATION=1\.00000,URI="stream1-1\.0\.part\.m4s",INDEPENDENT=YES/);
    assert.deepEqual(store.getSegment(1, 1), Buffer.from('seg1'));
});

test('録画・ライブとも init と完成セグメント1本で再生開始可能になる', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'recorded');
    store.setInit(1, Buffer.from('init'));
    store.addSegment(1, Buffer.from('seg0'), 1);
    assert.equal(store.isReady(1), true);

    store.create(2, 'live');
    store.setInit(2, Buffer.from('init'));
    store.addSegment(2, Buffer.from('seg0'), 1);
    assert.equal(store.isReady(2), true);
    store.addSegment(2, Buffer.from('seg1'), 1);
    assert.equal(store.isReady(2), true);
});

// 録画済みのエンコードは実時間より速く終わるため、エンコーダの正常終了をそのまま
// ストア破棄 (delete) に結び付けると、プレイヤーがまだ取得していない末尾のセグメントを
// 失ってしまう (実測: 9.8 分の録画で 363 秒まで再生できていたのに、エンコーダ終了と
// 同時にストアごと削除され、以後 60 秒経っても再生が戻らなかった)。
// markEnded() はストアを残したまま「これ以上セグメントが増えない」ことだけを記録する

test('recorded モードのプレイリストは PART / PRELOAD-HINT を出さず、markEnded 後に #EXT-X-ENDLIST が付く', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'recorded');
    store.setInit(1, Buffer.from('init'));
    pushSegments(store, 1, 3);

    let playlist = store.getPlaylist(1);
    assert.doesNotMatch(playlist, /#EXT-X-ENDLIST/);
    // 録画済みは常時 LL-HLS のタグを出さない (WebKit がライブ端パートを先取りして
    // 保持窓の判定が壊れるのを防ぐため。doc/streaming-refresh.md 参照)
    assert.doesNotMatch(playlist, /#EXT-X-PRELOAD-HINT/);
    assert.doesNotMatch(playlist, /#EXT-X-PART:/);
    assert.doesNotMatch(playlist, /#EXT-X-PART-INF/);
    assert.doesNotMatch(playlist, /#EXT-X-SERVER-CONTROL/);
    assert.match(playlist, /#EXT-X-START:TIME-OFFSET=0,PRECISE=YES/);

    store.markEnded(1);

    playlist = store.getPlaylist(1);
    assert.match(playlist, /#EXT-X-ENDLIST/);
    assert.doesNotMatch(playlist, /#EXT-X-PRELOAD-HINT/);
});

test('live モードのプレイリストは従来どおり PRELOAD-HINT を出し、markEnded 後は出さない', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'live');
    store.setInit(1, Buffer.from('init'));
    pushSegments(store, 1, 3);

    let playlist = store.getPlaylist(1);
    assert.doesNotMatch(playlist, /#EXT-X-ENDLIST/);
    assert.match(playlist, /#EXT-X-PRELOAD-HINT/);

    store.markEnded(1);

    playlist = store.getPlaylist(1);
    assert.match(playlist, /#EXT-X-ENDLIST/);
    assert.doesNotMatch(playlist, /#EXT-X-PRELOAD-HINT/);
});

test('markEnded はストアを破棄しない (終端後もセグメント取得は続けられる)', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'recorded');
    store.setInit(1, Buffer.from('init'));
    pushSegments(store, 1, 3);

    store.markEnded(1);

    assert.equal(store.has(1), true);
    assert.notEqual(store.getSegment(1, 0), null);
});

test('markEnded は待機中のブロッキング要求を解決する (これ以上パートが来ないため)', async () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'recorded');
    store.setInit(1, Buffer.from('init'));
    pushSegments(store, 1, 1);

    // まだ生成されていないセグメント 2 を要求する (通常は BLOCK_TIMEOUT まで待つ)
    const pending = store.getPart(1, 2, 0);

    let resolved = false;
    pending.then(() => {
        resolved = true;
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(resolved, false, '終端前に解決してはいけない');

    store.markEnded(1);

    assert.equal(await pending, null);
});

test('markEnded 後に未生成のパートを要求しても待たずに null を返す', async () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'recorded');
    store.setInit(1, Buffer.from('init'));
    pushSegments(store, 1, 1);
    store.markEnded(1);

    assert.equal(await store.getPart(1, 2, 0), null);
});

// 録画済み HLS の保持窓は「最新から N 本」ではなく「再生位置 (lastServedSeq) から
// 一定数より古いもの」を基準にする。最新からの本数だけで破棄すると、エンコードが
// 先行しているぶんプレイリストの先頭が再生位置を追い越してしまい、hls.js / Safari の
// ネイティブ HLS がライブエッジへ強制シークする不具合があった

test('録画済みは再生位置 (lastServedSeq) を基準に保持し、取得済みの手前だけ破棄する', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'recorded');
    store.setInit(1, Buffer.from('init'));
    pushSegments(store, 1, 200);

    // 再生位置が seq 150 まで進んだことにする (0〜150 を実際に取得済みにする)
    for (let seq = 0; seq <= 150; seq++) {
        store.getSegment(1, seq);
    }
    assert.equal(store.getAheadSegmentNum(1), 49);

    // エンコードがさらに進んで新しいセグメントが追加されると、古いセグメントの破棄が走る
    pushSegments(store, 1, 5);

    // KEEP_BEHIND (120) より手前 (seq < 150 - 120 = 30) の取得済みセグメントは破棄される
    assert.equal(store.getSegment(1, 29), null);
    // 境界 (seq 30) と、それ以降 (未取得分を含む) は保持される
    assert.notEqual(store.getSegment(1, 30), null);
    assert.notEqual(store.getSegment(1, 204), null);
});

test('録画済みで取得済みセグメントが無ければ、保持上限を超えても破棄しない (安全弁未満なら)', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'recorded');
    store.setInit(1, Buffer.from('init'));
    // lastServedSeq が判明していない (誰も取得していない) まま件数上限 (180) を超えて push する
    pushSegments(store, 1, 200);

    // 取得されていないセグメントは、保持上限だけを理由に削除しない
    assert.notEqual(store.getSegment(1, 0), null);
});

test('録画済みで取得位置が進まなくても、安全弁の上限を超えたセグメントは破棄する', () => {
    const store = new HLSMemoryStoreModel(logger);
    store.create(1, 'recorded');
    store.setInit(1, Buffer.from('init'));
    // 一度も取得されないまま (lastServedSeq が null のまま) 安全弁 (400) の上限を超えて push する
    pushSegments(store, 1, 450);

    // 安全弁を超えないよう、古いセグメントは取得済みでなくても破棄される (450 - 400 = 50 本破棄)
    assert.equal(store.getSegment(1, 49), null);
    assert.notEqual(store.getSegment(1, 50), null);
    assert.notEqual(store.getSegment(1, 449), null);
});

test('late join and unselected audio keep a bounded live window without changing the playlist', () => {
    const store = new HLSMemoryStoreModel(logger);
    for (const role of ['v', 'a1']) {
        store.create(1, 'live', role);
        store.setInit(1, Buffer.from('init'), role);
        for (let i = 0; i < 48; i++) {
            store.addSegment(1, Buffer.from([i]), 1, role);
            if (role === 'v' && i >= 6) store.getSegment(1, i, role);
        }
        const kept = Array.from({length: 48}, (_, i) => store.getSegment(1, i, role) !== null);
        assert.ok(kept.filter(Boolean).length <= 24);
        assert.equal(kept[23], false);
        assert.ok(kept.slice(-24).every(Boolean));
        assert.equal(store.getPlaylist(1, role).match(/#EXTINF:/g).length, 12);
        assert.equal(store.isPlaylistRequestTooOld(1, 0, role), true);
    }
});
