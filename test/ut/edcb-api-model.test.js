'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('reflect-metadata');

const EdcbApiModel = require('../../dist/model/api/edcb/EdcbApiModel').default;
const EdcbClient = require('../../dist/model/api/edcb/EdcbClient').default;
const { resolveEdcbErrorStatus } = require('../../dist/model/api/edcb/EdcbApiErrors');

// --- 固定フィクスチャ ---
const CHANNEL = { id: 1, networkId: 32391, serviceId: 23608 };
const CHANNELS = [CHANNEL];

// EdcbReserve の必須フィールドを埋めたオブジェクトヘルパー (実行時刻から未来にする)
function reserve(overrides = {}) {
    const startAt = Date.now() + 3600000;
    return {
        id: 100,
        title: '番組',
        startAt,
        endAt: startAt + 1800000,
        serviceName: 'CH',
        networkId: CHANNEL.networkId,
        transportStreamId: CHANNEL.networkId,
        serviceId: CHANNEL.serviceId,
        eventId: null,
        enabled: true,
        priority: 2,
        recMode: 1,
        startMarginSec: null,
        endMarginSec: null,
        comment: '',
        ...overrides,
    };
}

// EdcbRecInfo の必須フィールドを埋めたオブジェクトヘルパー
function recInfo(overrides = {}) {
    const startAt = Date.now() - 86400000;
    return {
        id: 200,
        filePath: '/edcb/prog.m2ts',
        title: '番組',
        startAt,
        endAt: startAt + 1800000,
        networkId: CHANNEL.networkId,
        transportStreamId: CHANNEL.networkId,
        serviceId: CHANNEL.serviceId,
        eventId: null,
        drops: 3,
        scrambles: 1,
        recStatus: 1,
        comment: '',
        ...overrides,
    };
}

// 呼ばれた引数を記録するスタブ生成ヘルパー
function stubFn(impl) {
    const fn = (...args) => {
        fn.calls.push(args);
        return impl ? impl(...args) : undefined;
    };
    fn.calls = [];
    return fn;
}

// EdcbApiModel のコンストラクタ引数を全部スタブで埋める
function createModel(overrides = {}) {
    const config = {
        dropLog: overrides.dropLogDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'edcb-drop-')),
        // 既存の取り込みテストは allowImport が有効な設定を前提にする。
        // 拒否側のテストは overrides.config で edcb を丸ごと差し替える
        edcb: { url: 'http://127.0.0.1:5510', allowImport: true },
        ...(overrides.config ?? {}),
    };
    const deps = {
        configuration: { getConfig: () => config },
        edcbClient: {
            getReserveInfos: stubFn(overrides.getReserveInfos ?? (async () => [])),
            getRecInfos: stubFn(overrides.getRecInfos ?? (async () => [])),
        },
        channelDB: { findAll: stubFn(overrides.channelFindAll ?? (async () => CHANNELS)) },
        reserveDB: { findAll: stubFn(overrides.reserveFindAll ?? (async () => [[], 0])) },
        programDB: { findEventRelayProgram: stubFn(overrides.findEventRelayProgram ?? (async () => null)) },
        recordedDB: {
            findAll: stubFn(overrides.recordedFindAll ?? (async () => [[], 0])),
            updateDropLogFileId: stubFn(overrides.updateDropLogFileId ?? (async () => undefined)),
        },
        dropLogFileDB: {
            insertOnce: stubFn(overrides.insertDropLogFile ?? (async () => 77)),
            deleteOnce: stubFn(overrides.deleteDropLogFile ?? (async () => undefined)),
        },
        reserveApiModel: {
            add: stubFn(overrides.reserveAdd ?? (async () => ({ reserveId: 900, preemptedReserves: [] }))),
        },
        logger: { getLogger: () => ({ system: { error: stubFn() } }) },
    };
    const model = new EdcbApiModel(
        deps.configuration,
        deps.edcbClient,
        deps.channelDB,
        deps.reserveDB,
        deps.programDB,
        deps.recordedDB,
        deps.dropLogFileDB,
        deps.reserveApiModel,
        deps.logger,
    );
    return { model, deps, config };
}

// 一時ディレクトリを後片付けする
function cleanup(dir) {
    fs.rmSync(dir, { recursive: true, force: true });
}

// -----------------------------------------------------------------------------
// 0. エラーメッセージ → HTTP ステータスの振り分け
// -----------------------------------------------------------------------------

test('未設定・不正 URL は 503、通信失敗・不正応答は 502、取り込み不許可は 403 に振り分ける', () => {
    assert.equal(resolveEdcbErrorStatus('EdcbIsNotConfigured'), 503);
    assert.equal(resolveEdcbErrorStatus('EdcbUrlIsInvalid'), 503);
    assert.equal(resolveEdcbErrorStatus('EdcbImportNotAllowed'), 403);
    assert.equal(resolveEdcbErrorStatus('EdcbRequestFailed: HTTP 500'), 502);
    assert.equal(resolveEdcbErrorStatus('EdcbRequestFailed: ETIMEDOUT'), 502);
    assert.equal(resolveEdcbErrorStatus('EdcbXml: invalid reserveinfo.ID'), 502);
    assert.equal(resolveEdcbErrorStatus('EdcbRecInfoPaginationIncomplete'), 502);
    assert.equal(resolveEdcbErrorStatus('SomethingElse'), null);
});

// -----------------------------------------------------------------------------
// 1. 未設定 (未設定なら API は 503 相当の明確なエラー)
// -----------------------------------------------------------------------------

test('edcb.url 未設定のクライアントは EdcbIsNotConfigured を投げる', async () => {
    const client = new EdcbClient({ getConfig: () => ({}) });
    await assert.rejects(client.getReserveInfos(), /EdcbIsNotConfigured/);
    await assert.rejects(client.getRecInfos(), /EdcbIsNotConfigured/);
});

test('空文字は未設定扱い、非 http/https・パース不能の URL は EdcbUrlIsInvalid を投げる', async () => {
    for (const url of ['', '   ']) {
        const client = new EdcbClient({ getConfig: () => ({ edcb: { url } }) });
        await assert.rejects(client.getReserveInfos(), /EdcbIsNotConfigured/);
    }
    for (const url of ['ftp://192.168.0.10:5510', 'not a url', 'file:///tmp/x']) {
        const client = new EdcbClient({ getConfig: () => ({ edcb: { url } }) });
        await assert.rejects(client.getReserveInfos(), /EdcbUrlIsInvalid/);
    }
});

test('未設定のクライアントをモデルが使ってもエラーはモデルを素通りして伝播する', async () => {
    const notConfigured = async () => {
        throw new Error('EdcbIsNotConfigured');
    };
    const { model } = createModel({
        getReserveInfos: notConfigured,
        getRecInfos: notConfigured,
    });
    await assert.rejects(model.getReserves(), /EdcbIsNotConfigured/);
    await assert.rejects(model.importReserves([100]), /EdcbIsNotConfigured/);
    await assert.rejects(model.getDrops(), /EdcbIsNotConfigured/);
    await assert.rejects(model.syncDrops(), /EdcbIsNotConfigured/);
});

test('存在しないポートへの GET は EdcbRequestFailed として包む (到達確認)', async () => {
    // 127.0.0.1:1 は通常誰にも聞かれていない。設定解決は通るため通信エラーで包まれる
    const client = new EdcbClient({ getConfig: () => ({ edcb: { url: 'http://127.0.0.1:1' } }) });
    await assert.rejects(client.getReserveInfos(), /EdcbRequestFailed/);
});

// -----------------------------------------------------------------------------
// 1b. EDCB 連携の実効状態 (GET /api/edcb/status)
// -----------------------------------------------------------------------------

test('未設定なら getStatus は configured:false と各フラグ false を返す', async () => {
    const { model } = createModel({ config: { edcb: undefined } });
    assert.deepEqual(await model.getStatus(), { configured: false, showReserves: false, allowImport: false, allowControl: false });
});

test('空文字・空白のみの URL は未設定として configured:false を返す', async () => {
    for (const url of ['', '   ']) {
        const { model } = createModel({ config: { edcb: { url } } });
        assert.deepEqual(await model.getStatus(), { configured: false, showReserves: false, allowImport: false, allowControl: false });
    }
});

test('設定済みなら各フラグを設定どおりに返す', async () => {
    const { model } = createModel({
        config: { edcb: { url: 'http://127.0.0.1:5510', showReserves: true, allowImport: true, ctrlUrl: 'tcp://127.0.0.1:4510', allowControl: true } },
    });
    assert.deepEqual(await model.getStatus(), { configured: true, showReserves: true, allowImport: true, allowControl: true });
});

test('フラグ未設定のときは表示・取り込みは false、制御は ctrlUrl が無いので false', async () => {
    const { model } = createModel({ config: { edcb: { url: 'http://127.0.0.1:5510' } } });
    assert.deepEqual(await model.getStatus(), { configured: true, showReserves: false, allowImport: false, allowControl: false });
});

test('allowControl 未設定でも ctrlUrl があれば制御は既定で許可、false 明示なら不許可', async () => {
    const { model } = createModel({ config: { edcb: { url: 'http://127.0.0.1:5510', ctrlUrl: 'tcp://127.0.0.1:4510' } } });
    assert.equal((await model.getStatus()).allowControl, true);
    const { model: model2 } = createModel({ config: { edcb: { url: 'http://127.0.0.1:5510', ctrlUrl: 'tcp://127.0.0.1:4510', allowControl: false } } });
    assert.equal((await model2.getStatus()).allowControl, false);
});

test('allowControl が true でも ctrlUrl が無ければ allowControl は false', async () => {
    const { model } = createModel({ config: { edcb: { url: 'http://127.0.0.1:5510', allowControl: true } } });
    assert.deepEqual(await model.getStatus(), { configured: true, showReserves: false, allowImport: false, allowControl: false });

    const { model: model2 } = createModel({ config: { edcb: { url: 'http://127.0.0.1:5510', allowControl: true, ctrlUrl: '   ' } } });
    assert.deepEqual(await model2.getStatus(), { configured: true, showReserves: false, allowImport: false, allowControl: false });
});

test('getStatus は実行のたびに設定を読み直す (ホットリロード)', async () => {
    const { model, config } = createModel();
    assert.deepEqual(await model.getStatus(), { configured: true, showReserves: false, allowImport: true, allowControl: false });

    config.edcb = { url: 'http://127.0.0.1:5510', showReserves: true, allowImport: false, ctrlUrl: 'tcp://127.0.0.1:4510', allowControl: true };
    assert.deepEqual(await model.getStatus(), { configured: true, showReserves: true, allowImport: false, allowControl: true });

    config.edcb = undefined;
    assert.deepEqual(await model.getStatus(), { configured: false, showReserves: false, allowImport: false, allowControl: false });
});

// -----------------------------------------------------------------------------
// 2. 予約計画の取得 (DB は変更しない)
// -----------------------------------------------------------------------------

test('予約計画は局・既存予約と突き合わせて状態と channelId を返す', async () => {
    const rImport = reserve({ id: 1 });
    const rUnknown = reserve({ id: 2, networkId: 11111, serviceId: 22222 });
    const rEnded = reserve({ id: 3, startAt: Date.now() - 7200000, endAt: Date.now() - 3600000 });
    const rDisabled = reserve({ id: 4, enabled: false });
    const { model, deps } = createModel({
        getReserveInfos: async () => [rImport, rUnknown, rEnded, rDisabled],
        reserveFindAll: async () => [[{ channelId: CHANNEL.id, startAt: rImport.startAt, endAt: rImport.endAt }], 1],
    });

    const result = await model.getReserves();
    assert.deepEqual(
        result.reserves.map(x => [x.reserveId, x.status, x.channelId]),
        [
            [1, 'duplicate', CHANNEL.id],
            [2, 'unknownChannel', null],
            [3, 'ended', CHANNEL.id],
            [4, 'disabled', CHANNEL.id],
        ],
    );
    // DB への書き込みはしていない
    assert.equal(deps.reserveApiModel.add.calls.length, 0);
    assert.equal(deps.recordedDB.updateDropLogFileId.calls.length, 0);
});

// -----------------------------------------------------------------------------
// 3. 予約の取り込み
// -----------------------------------------------------------------------------

test('allowImport 未設定の取り込みは EdcbImportNotAllowed で拒否され、予約も EDCB 取得も発生しない', async () => {
    const { model, deps } = createModel({ config: { edcb: { url: 'http://127.0.0.1:5510' } } });

    await assert.rejects(model.importReserves([100]), /EdcbImportNotAllowed/);
    // 拒否は計画の取得より手前で起き、予約の追加も EDCB への取得も発生しない
    assert.equal(deps.reserveApiModel.add.calls.length, 0);
    assert.equal(deps.edcbClient.getReserveInfos.calls.length, 0);
});

test('引き継ぎ用の取り込み (takeoverImport) は allowImport が無効でも動き、通常の取り込みは拒否されたまま', async () => {
    const { model, deps } = createModel({ config: { edcb: { url: 'http://127.0.0.1:5510', allowImport: false } } });
    await assert.rejects(model.importReserves([100]), /EdcbImportNotAllowed/);
    assert.equal(deps.edcbClient.getReserveInfos.calls.length, 0);

    const result = await model.takeoverImport([100]);
    // 許可の確認を通り、計画の取得 (EDCB の予約の読み取り) まで進む
    assert.ok(deps.edcbClient.getReserveInfos.calls.length > 0);
    assert.equal(result.results.length, 1);
    assert.equal(result.results[0].reserveId, 100);
});

test('allowImport false の取り込みも EdcbImportNotAllowed で拒否される', async () => {
    const { model, deps } = createModel({
        config: { edcb: { url: 'http://127.0.0.1:5510', allowImport: false } },
    });

    await assert.rejects(model.importReserves([100]), /EdcbImportNotAllowed/);
    assert.equal(deps.reserveApiModel.add.calls.length, 0);
    assert.equal(deps.edcbClient.getReserveInfos.calls.length, 0);
});

test('allowImport true なら従来どおり取り込める', async () => {
    const r = reserve({ id: 100 });
    const { model, deps } = createModel({
        config: { edcb: { url: 'http://127.0.0.1:5510', allowImport: true } },
        getReserveInfos: async () => [r],
    });

    const result = await model.importReserves([100]);
    assert.deepEqual(result.results, [{ reserveId: 100, imported: true, addedReserveId: 900 }]);
    assert.equal(deps.reserveApiModel.add.calls.length, 1);
});

test('取り込みは eventId と DB の番組から programId を引き、マージンの秒を継承する', async () => {
    const r = reserve({
        id: 100,
        eventId: 555,
        startMarginSec: 5,
        endMarginSec: 10,
    });
    const { model, deps } = createModel({
        getReserveInfos: async () => [r],
        findEventRelayProgram: async () => ({ id: 4242, startAt: r.startAt }),
    });

    const result = await model.importReserves([100]);
    assert.deepEqual(result.results, [{ reserveId: 100, imported: true, addedReserveId: 900 }]);

    const addCalls = deps.reserveApiModel.add.calls;
    assert.equal(addCalls.length, 1);
    const option = addCalls[0][0];
    assert.equal(option.programId, 4242);
    assert.equal(option.timeSpecifiedOption, undefined);
    // EDCB のマージンは秒のまま引き継がれる (予約オプションも秒)
    assert.equal(option.startMarginSec, 5);
    assert.equal(option.endMarginSec, 10);
    assert.equal(option.allowEndLack, true);
    // priority などは既定に委ねる (設定しない)
    assert.equal(option.priority, undefined);
});

test('番組が DB に無い eventId・eventId 無しの予約は時刻指定予約として登録する', async () => {
    const base = Date.now() + 3600000;
    const rWithEvent = reserve({ id: 100, eventId: 555, startAt: base, endAt: base + 1800000 });
    const rNoEvent = reserve({ id: 101, eventId: null, startAt: base + 3600000, endAt: base + 5400000 });
    const { model, deps } = createModel({
        getReserveInfos: async () => [rWithEvent, rNoEvent],
        findEventRelayProgram: async () => null,
    });

    const result = await model.importReserves([100, 101]);
    assert.equal(result.results.length, 2);
    assert.ok(result.results.every(x => x.imported === true));

    const options = deps.reserveApiModel.add.calls.map(call => call[0]);
    assert.equal(options.length, 2);
    for (const [i, option] of options.entries()) {
        assert.equal(option.programId, undefined);
        assert.deepEqual(option.timeSpecifiedOption, {
            name: '番組',
            channelId: CHANNEL.id,
            startAt: i === 0 ? rWithEvent.startAt : rNoEvent.startAt,
            endAt: i === 0 ? rWithEvent.endAt : rNoEvent.endAt,
        });
    }
});

test('重複実行: 同一 ID の重複指定は 1 回だけ処理し、2 回目は重複として弾く', async () => {
    const r = reserve({ id: 100 });
    const { model, deps } = createModel({
        getReserveInfos: async () => [r],
        // 1 回目: 既存予約なし / 2 回目: 1 回目で追加された予約が既にある
        reserveFindAll: async () => [[], 0],
    });

    const first = await model.importReserves([100, 100]);
    assert.equal(first.results.length, 1);
    assert.equal(first.results[0].imported, true);
    assert.equal(deps.reserveApiModel.add.calls.length, 1);

    // 2 回目: 既存予約として重なりのある予約が返る → duplicate で止まる
    // (モデルが保持しているのは reserveDB オブジェクトそのものなので、メソッドを差し替える)
    deps.reserveDB.findAll = stubFn(async () => [[{ channelId: CHANNEL.id, startAt: r.startAt, endAt: r.endAt }], 1]);
    const second = await model.importReserves([100]);
    assert.deepEqual(second.results, [{ reserveId: 100, imported: false, reason: 'duplicate' }]);
    assert.equal(deps.reserveApiModel.add.calls.length, 1);
});

test('部分失敗: 1 件の失敗で残りを止めず、ID ごとに成否と理由を返す', async () => {
    const base = Date.now() + 3600000;
    const r1 = reserve({ id: 1, startAt: base, endAt: base + 1800000 });
    const r2 = reserve({ id: 2, startAt: base + 3600000, endAt: base + 5400000 });
    const r3 = reserve({ id: 3, startAt: base + 7200000, endAt: base + 9000000 });
    const { model, deps } = createModel({
        getReserveInfos: async () => [r1, r2, r3],
        reserveAdd: async option => {
            if (option.timeSpecifiedOption.startAt === r2.startAt) {
                throw new Error('ReserveAddFailed');
            }
            return { reserveId: 900 + (option.timeSpecifiedOption.startAt % 1000), preemptedReserves: [] };
        },
    });

    const result = await model.importReserves([1, 2, 3]);
    assert.equal(result.results.length, 3);
    assert.equal(result.results[0].imported, true);
    assert.equal(result.results[1].imported, false);
    assert.equal(result.results[1].reason, 'ReserveAddFailed');
    assert.equal(result.results[2].imported, true);
    // 失敗した件でも残りは処理される (add は 3 回呼ばれている)
    assert.equal(deps.reserveApiModel.add.calls.length, 3);
});

test('存在しない ID は NotFound、取り込み不可の ID は計画状態を理由として返す', async () => {
    const r = reserve({ id: 100, enabled: false });
    const { model } = createModel({ getReserveInfos: async () => [r] });

    const result = await model.importReserves([100, 999]);
    assert.deepEqual(result.results, [
        { reserveId: 100, imported: false, reason: 'disabled' },
        { reserveId: 999, imported: false, reason: 'NotFound' },
    ]);
});

// -----------------------------------------------------------------------------
// 4. ドロップの対応づけ予定 (ファイル名ベース)
// -----------------------------------------------------------------------------

test('ドロップ予定はベースネーム一致で対応づき、時刻や局は使わない', async () => {
    const info = recInfo({ id: 200, filePath: 'D:\\EDCB\\Recorded\\prog.m2ts', drops: 3, scrambles: 1 });
    const { model } = createModel({
        getRecInfos: async () => [info],
        recordedFindAll: async () => [
            [
                {
                    id: 500,
                    dropLogFileId: null,
                    videoFiles: [{ filePath: '/recorded/2026/prog.m2ts' }],
                },
            ],
            1,
        ],
    });

    const result = await model.getDrops();
    assert.deepEqual(result.drops, [
        {
            recordedId: 500,
            title: '番組',
            drops: 3,
            scrambles: 1,
            edcbRecInfoId: 200,
            fileName: 'prog.m2ts',
        },
    ]);
});

test('同名複数はスキップ: EDCB 側・EPGStation 側どちらで複数でも予定に出ない', async () => {
    const infoA = recInfo({ id: 1, filePath: 'D:\\EDCB\\Recorded\\dup.m2ts' });
    const infoB = recInfo({ id: 2, filePath: '/mnt/edcb/dup.m2ts' });
    const recorded = [
        {
            id: 500,
            dropLogFileId: null,
            videoFiles: [{ filePath: '/recorded/dup.m2ts' }],
        },
    ];

    // EDCB 側で同名複数
    const byEdcb = createModel({ getRecInfos: async () => [infoA, infoB], recordedFindAll: async () => [recorded, 1] });
    assert.equal((await byEdcb.model.getDrops()).drops.length, 0);
    assert.equal((await byEdcb.model.syncDrops()).results.length, 0);

    // EPGStation 側で同名複数 (別録画)
    const recordedDup = [
        { id: 500, dropLogFileId: null, videoFiles: [{ filePath: '/recorded/a/dup.m2ts' }] },
        { id: 501, dropLogFileId: null, videoFiles: [{ filePath: '/recorded/b/dup.m2ts' }] },
    ];
    const byStation = createModel({ getRecInfos: async () => [infoA], recordedFindAll: async () => [recordedDup, 2] });
    assert.equal((await byStation.model.getDrops()).drops.length, 0);
});

// -----------------------------------------------------------------------------
// 5. ドロップの保存
// -----------------------------------------------------------------------------

test('保存は edcb-{recordedId}.log を作り DropLogFile 行を挿入して録画に紐づける', async () => {
    const dropLogDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edcb-drop-'));
    const info = recInfo({ id: 200, filePath: 'D:\\EDCB\\Recorded\\prog.m2ts', drops: 3, scrambles: 1 });
    const { model, deps } = createModel({
        dropLogDir,
        getRecInfos: async () => [info],
        recordedFindAll: async () => [
            [{ id: 500, dropLogFileId: null, videoFiles: [{ filePath: '/recorded/prog.m2ts' }] }],
            1,
        ],
        insertDropLogFile: async () => 77,
    });

    try {
        const result = await model.syncDrops();
        assert.deepEqual(result.results, [{ recordedId: 500, synced: true, dropLogFileId: 77 }]);

        // ファイルが作られ、中身が EDCB の情報を記している
        const filePath = path.join(dropLogDir, 'edcb-500.log');
        assert.ok(fs.existsSync(filePath));
        const text = fs.readFileSync(filePath, 'utf-8');
        assert.match(text, /EDCB 録画情報/);
        assert.match(text, /edcbRecInfoId: 200/);
        assert.match(text, /drops: 3/);
        assert.match(text, /scrambles: 1/);
        assert.match(text, /filePath: D:\\EDCB\\Recorded\\prog\.m2ts/);

        // DB 行は RecorderModel と同じくベースネームのみを filePath に保存する
        const inserted = deps.dropLogFileDB.insertOnce.calls[0][0];
        assert.equal(inserted.errorCnt, 0);
        assert.equal(inserted.dropCnt, 3);
        assert.equal(inserted.scramblingCnt, 1);
        assert.equal(inserted.filePath, 'edcb-500.log');
        // 録画への紐づけ
        assert.deepEqual(deps.recordedDB.updateDropLogFileId.calls[0], [500, 77]);
    } finally {
        cleanup(dropLogDir);
    }
});

test('dropLogFileId ありはスキップ: 上書きせず行も文件も作らない', async () => {
    const dropLogDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edcb-drop-'));
    const info = recInfo({ id: 200, filePath: 'D:\\EDCB\\Recorded\\prog.m2ts' });
    const { model, deps } = createModel({
        dropLogDir,
        getRecInfos: async () => [info],
        recordedFindAll: async () => [
            [{ id: 500, dropLogFileId: 5, videoFiles: [{ filePath: '/recorded/prog.m2ts' }] }],
            1,
        ],
    });

    try {
        const result = await model.syncDrops();
        assert.deepEqual(result.results, [{ recordedId: 500, synced: false, reason: 'DropLogFileAlreadyExists' }]);
        assert.equal(deps.dropLogFileDB.insertOnce.calls.length, 0);
        assert.equal(deps.recordedDB.updateDropLogFileId.calls.length, 0);
        assert.equal(fs.existsSync(path.join(dropLogDir, 'edcb-500.log')), false);
    } finally {
        cleanup(dropLogDir);
    }
});

test('途中失敗では作ったファイルと行を戻す (紐づけ失敗・行挿入失敗の両方)', async () => {
    // 紐づけ (updateDropLogFileId) が失敗 → 行を削除しファイルも消す
    const dropLogDir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'edcb-drop-'));
    const info = recInfo({ id: 200, filePath: 'D:\\EDCB\\Recorded\\prog.m2ts' });
    const linkFail = createModel({
        dropLogDir: dropLogDir1,
        getRecInfos: async () => [info],
        recordedFindAll: async () => [
            [{ id: 500, dropLogFileId: null, videoFiles: [{ filePath: '/recorded/prog.m2ts' }] }],
            1,
        ],
        insertDropLogFile: async () => 77,
        updateDropLogFileId: async () => {
            throw new Error('UpdateFailed');
        },
    });
    try {
        const result = await linkFail.model.syncDrops();
        assert.equal(result.results[0].synced, false);
        assert.equal(result.results[0].reason, 'UpdateFailed');
        assert.deepEqual(linkFail.deps.dropLogFileDB.deleteOnce.calls[0], [77]);
        assert.equal(fs.existsSync(path.join(dropLogDir1, 'edcb-500.log')), false);
    } finally {
        cleanup(dropLogDir1);
    }

    // 行挿入 (insertOnce) が失敗 → ファイルだけ消す
    const dropLogDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'edcb-drop-'));
    const insertFail = createModel({
        dropLogDir: dropLogDir2,
        getRecInfos: async () => [info],
        recordedFindAll: async () => [
            [{ id: 501, dropLogFileId: null, videoFiles: [{ filePath: '/recorded/prog.m2ts' }] }],
            1,
        ],
        insertDropLogFile: async () => {
            throw new Error('InsertFailed');
        },
    });
    try {
        const result = await insertFail.model.syncDrops();
        assert.equal(result.results[0].synced, false);
        assert.equal(result.results[0].reason, 'InsertFailed');
        assert.equal(insertFail.deps.dropLogFileDB.deleteOnce.calls.length, 0);
        assert.equal(fs.existsSync(path.join(dropLogDir2, 'edcb-501.log')), false);
    } finally {
        cleanup(dropLogDir2);
    }
});

test('部分失敗と重複実行: 1 件の失敗で残りを止めず、同一録画への二重保存はスキップする', async () => {
    const dropLogDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edcb-drop-'));
    // 1 本の録画に 2 本の動画ファイル (別ベースネーム) が当たり、2 件の EDCB info が対応づく
    const infoA = recInfo({ id: 1, filePath: 'D:\\EDCB\\Recorded\\a.m2ts' });
    const infoB = recInfo({ id: 2, filePath: 'D:\\EDCB\\Recorded\\b.m2ts' });
    const { model, deps } = createModel({
        dropLogDir,
        getRecInfos: async () => [infoA, infoB],
        recordedFindAll: async () => [
            [
                {
                    id: 500,
                    dropLogFileId: null,
                    videoFiles: [{ filePath: '/recorded/a.m2ts' }, { filePath: '/recorded/b.m2ts' }],
                },
            ],
            1,
        ],
        insertDropLogFile: async dropLogFile => {
            if (dropLogFile.filePath === 'edcb-500.log') return 77;
            throw new Error('InsertFailed');
        },
    });

    try {
        const result = await model.syncDrops();
        assert.equal(result.results.length, 2);
        // 先に成功した方 (a.m2ts → edcb-500.log) が保存され、
        // 次は失敗 (b.m2ts) するが、同じ録画への再保存は二重実行としてスキップされる
        const synced = result.results.find(x => x.synced === true);
        const failed = result.results.find(x => x.synced === false);
        assert.equal(synced.recordedId, 500);
        assert.equal(synced.dropLogFileId, 77);
        assert.equal(failed.recordedId, 500);
        assert.ok(failed.reason === 'InsertFailed' || failed.reason === 'AlreadySyncedInThisRun');
        assert.equal(fs.existsSync(path.join(dropLogDir, 'edcb-500.log')), true);
    } finally {
        cleanup(dropLogDir);
    }
});

test('開始時刻が合わない番組 (使い回しのイベント ID) は時刻指定予約にする', async () => {
    const r = reserve({ id: 101, eventId: 555 });
    const { model, deps } = createModel({
        getReserveInfos: async () => [r],
        findEventRelayProgram: async () => ({ id: 4242, startAt: r.startAt + 24 * 3600 * 1000 }),
    });

    await model.importReserves([101]);
    const option = deps.reserveApiModel.add.calls[0][0];
    assert.equal(option.programId, undefined);
    assert.equal(option.timeSpecifiedOption.startAt, r.startAt);
});
