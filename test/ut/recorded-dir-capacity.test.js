'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const {
    DEFAULT_STORAGE_FALLBACK_CONFIG,
    estimateRecordingDataBytes,
    estimateRecordingBytes,
    resolveStorageFallbackConfig,
    selectRecordedDir,
    simulateRecordedDirCapacity,
} = require('../../dist/model/operator/recording/RecordedDirCapacity');

const GB = 1024 * 1024 * 1024;
const dir = name => ({ name, path: `X:\\${name}` });

// 余裕を 0 にして「番組本体の見積もり」だけを見るための設定
const noMargin = extra =>
    Object.assign(
        {},
        DEFAULT_STORAGE_FALLBACK_CONFIG,
        { marginBytes: 0, bitrate: { ...DEFAULT_STORAGE_FALLBACK_CONFIG.bitrate } },
        extra,
    );

test('番組長とビットレートから録画サイズを見積もる', () => {
    // 30 分 × 19Mbps / 8 = 4275MB
    const bytes = estimateRecordingBytes(30 * 60 * 1000, 'GR', noMargin());
    assert.equal(bytes, Math.round((30 * 60 * 19_000_000) / 8));
});

test('放送種別ごとに既定ビットレートを使い分ける', () => {
    const gr = estimateRecordingBytes(60 * 60 * 1000, 'GR', noMargin());
    const bs = estimateRecordingBytes(60 * 60 * 1000, 'BS', noMargin());
    const bs4k = estimateRecordingBytes(60 * 60 * 1000, 'BS4K', noMargin());
    assert.ok(bs > gr, 'BS は GR より大きい');
    assert.ok(bs4k > bs, 'BS4K は BS より大きい');
});

test('表に無い放送種別 (県外地上波 NW*) は既定ビットレートで見積もる', () => {
    const nw = estimateRecordingBytes(30 * 60 * 1000, 'NW7', noMargin());
    assert.equal(nw, Math.round((30 * 60 * 19_000_000) / 8));
});

test('余裕 (marginBytes) が見積もりに加算される', () => {
    const c = Object.assign({}, DEFAULT_STORAGE_FALLBACK_CONFIG, { marginBytes: 2 * GB });
    const bytes = estimateRecordingBytes(30 * 60 * 1000, 'GR', c);
    assert.equal(bytes, Math.round((30 * 60 * 19_000_000) / 8) + 2 * GB);
});

test('30 分の GR 表示見積もりは既定の余裕を含まない', () => {
    const config = resolveStorageFallbackConfig(undefined);
    assert.equal(estimateRecordingDataBytes(30 * 60 * 1000, 'GR', config), 4_275_000_000);
    assert.equal(estimateRecordingBytes(30 * 60 * 1000, 'GR', config), 4_275_000_000 + config.marginBytes);
});

test('番組長が負や 0 でも負のサイズにならない', () => {
    assert.equal(estimateRecordingBytes(-1000, 'GR', noMargin()), 0);
    assert.equal(estimateRecordingBytes(0, 'GR', noMargin()), 0);
});

test('第一候補に空きがあればそのまま使う', () => {
    const r = selectRecordedDir(
        [
            { dir: dir('TS'), freeBytes: 100 * GB },
            { dir: dir('TS1'), freeBytes: 500 * GB },
        ],
        10 * GB,
    );
    assert.equal(r.reason, 'primary');
    assert.equal(r.dir.name, 'TS');
});

test('第一候補が足りなければ次の候補へ振り替える', () => {
    const r = selectRecordedDir(
        [
            { dir: dir('TS'), freeBytes: 1 * GB },
            { dir: dir('TS1'), freeBytes: 50 * GB },
        ],
        10 * GB,
    );
    assert.equal(r.reason, 'fallback');
    assert.equal(r.dir.name, 'TS1');
});

test('満杯になり次第、順次さらに次の候補へ送る', () => {
    const candidates = [
        { dir: dir('TS'), freeBytes: 0 },
        { dir: dir('TS1'), freeBytes: 1 * GB },
        { dir: dir('TS2'), freeBytes: 7000 * GB },
    ];
    const r = selectRecordedDir(candidates, 10 * GB);
    assert.equal(r.reason, 'fallback');
    assert.equal(r.dir.name, 'TS2');
});

test('どこも足りない場合は最も空きが大きい候補を使い insufficient を返す', () => {
    const r = selectRecordedDir(
        [
            { dir: dir('TS'), freeBytes: 1 * GB },
            { dir: dir('TS1'), freeBytes: 5 * GB },
            { dir: dir('TS2'), freeBytes: 3 * GB },
        ],
        100 * GB,
    );
    assert.equal(r.reason, 'insufficient');
    assert.equal(r.dir.name, 'TS1');
});

test('空き容量を 1 つも取得できない場合は第一候補のまま進める', () => {
    const r = selectRecordedDir(
        [
            { dir: dir('TS'), freeBytes: null },
            { dir: dir('TS1'), freeBytes: null },
        ],
        10 * GB,
    );
    assert.equal(r.reason, 'unknown');
    assert.equal(r.dir.name, 'TS');
    assert.equal(r.freeBytes, null);
});

test('空き容量を取得できなかった候補は飛ばして次を見る', () => {
    const r = selectRecordedDir(
        [
            { dir: dir('TS'), freeBytes: null },
            { dir: dir('TS1'), freeBytes: 50 * GB },
        ],
        10 * GB,
    );
    assert.equal(r.reason, 'fallback');
    assert.equal(r.dir.name, 'TS1');
});

test('候補が空なら null', () => {
    assert.equal(selectRecordedDir([], 1), null);
});

test('設定は未指定・範囲外なら既定へ丸める', () => {
    const d = resolveStorageFallbackConfig(undefined);
    assert.equal(d.enabled, true);
    assert.equal(d.marginBytes, DEFAULT_STORAGE_FALLBACK_CONFIG.marginBytes);
    assert.equal(d.overrideBitrate, null);

    const off = resolveStorageFallbackConfig({ storageFallbackEnabled: false });
    assert.equal(off.enabled, false);

    // 0 以下・非数のビットレートは上書きせず放送種別ごとの既定を使う
    for (const bad of [0, -5, 'x', null]) {
        assert.equal(resolveStorageFallbackConfig({ storageFallbackBitrateMbps: bad }).overrideBitrate, null);
    }

    const over = resolveStorageFallbackConfig({ storageFallbackBitrateMbps: 24 });
    assert.equal(over.overrideBitrate, 24_000_000);

    const margin = resolveStorageFallbackConfig({ storageFallbackMarginMB: 512 });
    assert.equal(margin.marginBytes, 512 * 1024 * 1024);
});

test('ビットレートを上書きすると放送種別によらずその値を使う', () => {
    const c = resolveStorageFallbackConfig({ storageFallbackBitrateMbps: 8, storageFallbackMarginMB: 0 });
    const gr = estimateRecordingBytes(60 * 60 * 1000, 'GR', c);
    const bs = estimateRecordingBytes(60 * 60 * 1000, 'BS', c);
    assert.equal(gr, bs);
    assert.equal(gr, Math.round((60 * 60 * 8_000_000) / 8));
});

test('保存先容量シミュレーションは順次割当し、除外予約を飛ばして最初の不足を返す', () => {
    const config = noMargin({ overrideBitrate: 8_000_000 });
    const dirs = [
        { dir: dir('A'), freeBytes: 15_000_000 },
        { dir: dir('B'), freeBytes: 6_000_000 },
    ];
    const result = simulateRecordedDirCapacity(
        [
            { id: 3, startAt: 30_000, endAt: 40_000, channelType: 'GR', plannedTunerIndex: 0 },
            { id: 5, startAt: 40_000, endAt: 50_000, channelType: 'GR', plannedTunerIndex: 1 },
            { id: 2, startAt: 20_000, endAt: 30_000, channelType: 'GR', isConflict: true },
            { id: 4, startAt: 40_000, endAt: 50_000, channelType: 'GR', isSkip: true },
        ],
        dirs,
        config,
    );
    assert.deepEqual(result.firstInsufficientReserve, { id: 5, startAt: 40_000, dirName: 'B' });
    assert.deepEqual(result.firstInsufficientReserveByDir, { B: { id: 5, startAt: 40_000, name: '' } });
    assert.equal(result.reservedEstimatedSize.A, 10_000_000);
    assert.equal(result.reservedEstimatedSize.B, 10_000_000);
    assert.equal(result.reservedEstimatedSize.B, 10_000_000);
    assert.deepEqual(
        dirs.map(d => d.freeBytes),
        [15_000_000, 6_000_000],
        '入力候補は変更しない',
    );
});

test('容量シミュレーションは余裕込みで保存先を選び、表示合計に余裕を加えない', () => {
    const config = Object.assign({}, DEFAULT_STORAGE_FALLBACK_CONFIG, {
        marginBytes: 3_000_000,
        overrideBitrate: 8_000_000,
    });
    const result = simulateRecordedDirCapacity(
        [{ id: 1, startAt: 0, endAt: 1000, channelType: 'GR' }],
        [
            { dir: dir('A'), freeBytes: 2_000_000 },
            { dir: dir('B'), freeBytes: 10_000_000 },
        ],
        config,
    );
    assert.equal(result.reservedEstimatedSize.B, 1_000_000);
    assert.equal(result.reservedEstimatedSize.A, 0);
    assert.equal(result.firstInsufficientReserve, null);
});

test('legacy の null チューナー予約も容量見込みへ含め、最初の不足予約名を返す', () => {
    const result = simulateRecordedDirCapacity(
        [{ id: 7, name: 'legacy番組', startAt: 100, endAt: 1100, channelType: 'GR', plannedTunerIndex: null }],
        [{ dir: dir('A'), freeBytes: 1 }],
        noMargin({ overrideBitrate: 8_000_000 }),
    );
    assert.equal(result.reservedEstimatedSize.A, 1_000_000);
    assert.deepEqual(result.firstInsufficientReserveByDir, { A: { id: 7, startAt: 100, name: 'legacy番組' } });
});

test('保存先シミュレーションの見積もり長に予約マージンを含める', () => {
    const result = simulateRecordedDirCapacity(
        [
            {
                id: 1,
                startAt: 100,
                endAt: 1100,
                channelType: 'GR',
                plannedTunerIndex: 1,
                startMarginMs: 500,
                endMarginMs: 1500,
            },
        ],
        [{ dir: dir('A'), freeBytes: 100_000_000 }],
        noMargin({ overrideBitrate: 8_000_000 }),
    );
    assert.equal(result.reservedEstimatedSize.A, 3_000_000);
    assert.equal(result.firstInsufficientReserve, null);
});

test('個別放送波のビットレートはNW系にも適用し、全体上書きを優先する',()=>{
    const config=resolveStorageFallbackConfig({storageBitrateGRMbps:10,storageBitrateBSMbps:22});
    assert.equal(estimateRecordingDataBytes(1000,'NW8',config),1250000);
    assert.equal(estimateRecordingDataBytes(1000,'BS',config),2750000);
    assert.equal(estimateRecordingDataBytes(1000,'CS',config),2500000);
    assert.equal(estimateRecordingDataBytes(1000,'BS',resolveStorageFallbackConfig({storageBitrateBSMbps:22,storageFallbackBitrateMbps:8})),1000000);
});
test('同一filesystemの別ディレクトリでは容量を重複して見積もらない',()=>{
    const result=simulateRecordedDirCapacity([
        {id:1,startAt:0,endAt:5000,channelType:'GR'},
        {id:2,startAt:5000,endAt:10000,channelType:'GR'},
    ],[
        {dir:dir('A'),freeBytes:8000000,filesystemKey:'device:1'},
        {dir:dir('B'),freeBytes:8000000,filesystemKey:'device:1'},
        {dir:dir('C'),freeBytes:7000000,filesystemKey:'device:2'},
    ],noMargin({overrideBitrate:8000000}));
    assert.deepEqual(result.reservedEstimatedSize,{A:5000000,B:0,C:5000000});
});
test('余裕領域は録画ごとに消費せず、保存先固有の残容量閾値も尊重する',()=>{
    const cfg=noMargin({overrideBitrate:8000000,marginBytes:3000000});
    const result=simulateRecordedDirCapacity([
        {id:1,startAt:0,endAt:1000,channelType:'GR'},
        {id:2,startAt:1000,endAt:2000,channelType:'GR'},
    ],[{dir:{...dir('A'),limitThreshold:10},freeBytes:6000000},{dir:dir('B'),freeBytes:6000000}],cfg);
    assert.equal(result.reservedEstimatedSize.A,0);
    assert.equal(result.reservedEstimatedSize.B,2000000);
    assert.equal(result.firstInsufficientReserve,null);
});
