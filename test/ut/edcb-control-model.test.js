'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
require('reflect-metadata');

const EdcbControlModel = require('../../dist/model/api/edcb/EdcbControlModel').default;
const EdcbCtrlCmdClientProvider = require('../../dist/model/api/edcb/EdcbCtrlCmdClientProvider').default;
const { CtrlCmdError } = require('../../dist/model/api/edcb/ctrlcmd/CtrlCmdClient');

// --- 固定フィクスチャ ---
// EDCB の予約制御は本番の録画機に書き込むため、時刻は基準から決める。
// 「終了済み」判定は呼び出し時の Date.now() と比べるため、番組の時刻は実基準から組む
const NOW = Date.now();
const FIVE_MIN_MS = 5 * 60 * 1000;

const PROGRAM = {
    id: 500,
    channelId: 1,
    networkId: 32391,
    serviceId: 23608,
    eventId: 4096,
    startAt: NOW + 3600000,
    endAt: NOW + 3600000 + 1800000,
    name: '番組',
};
const CHANNEL = { id: 1, networkId: 32391, serviceId: 23608, name: 'CH', halfWidthName: 'CH' };
const SERVICE = {
    onid: 32391,
    tsid: 7,
    sid: 23608,
    serviceType: 1,
    partialReceptionFlag: 0,
    serviceProviderName: '',
    serviceName: 'EDCB CH',
    networkName: '',
    tsName: '',
    remoteControlKeyId: 0,
};
const EVENT = {
    onid: 32391,
    tsid: 7,
    sid: 23608,
    eid: 4096,
    hasStartTime: true,
    startTime: PROGRAM.startAt,
    hasDuration: true,
    durationSec: 1800,
    shortEventName: 'EDCB 番組',
};
const SERVICE_EVENT_INFO = { serviceInfo: SERVICE, eventList: [EVENT] };

// EdcbReserveData の全フィールドを埋めたヘルパー (差分テストで元オブジェクトとして使う)
function baseRecSetting(overrides = {}) {
    return {
        recMode: 1,
        priority: 2,
        tuijyuuFlag: true,
        serviceMode: 0,
        pittariFlag: false,
        batFilePath: '',
        recFolderList: [],
        suspendMode: 0,
        rebootFlag: false,
        useMarginFlag: false,
        startMargin: 0,
        endMargin: 0,
        continueRecFlag: false,
        partialRecFlag: 0,
        tunerId: 0,
        partialRecFolder: [],
        rawTrailingBytes: Buffer.alloc(0),
        ...overrides,
    };
}

function reserveData(overrides = {}) {
    const { recSetting, ...rest } = overrides;
    return {
        title: '番組',
        startTime: PROGRAM.startAt,
        durationSecond: 1800,
        stationName: 'EDCB CH',
        onid: 32391,
        tsid: 7,
        sid: 23608,
        eid: 4096,
        comment: '',
        reserveId: 100,
        overlapMode: 0,
        startTimeEpg: PROGRAM.startAt,
        recSetting: baseRecSetting(),
        recFileNameList: [],
        rawByteAfterReserveId: 0,
        rawStringAfterOverlapMode: '',
        rawIntAfterRecSetting: 0,
        rawTrailingInt: 0,
        rawTrailingBytes: Buffer.alloc(0),
        ...rest,
        ...(recSetting !== undefined ? { recSetting: baseRecSetting(recSetting) } : {}),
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

// 偽の CtrlCmdClient (全メソッドを呼び出し記録付きでスタブする)
function createFakeClient(overrides = {}) {
    return {
        enumReserve: stubFn(overrides.enumReserve ?? (async () => [])),
        addReserve: stubFn(overrides.addReserve ?? (async () => undefined)),
        chgReserve: stubFn(overrides.chgReserve ?? (async () => undefined)),
        delReserve: stubFn(overrides.delReserve ?? (async () => undefined)),
        enumService: stubFn(overrides.enumService ?? (async () => [SERVICE])),
        enumPgInfoEx: stubFn(overrides.enumPgInfoEx ?? (async () => [SERVICE_EVENT_INFO])),
        // 通知の監視を試すテストだけが渡す (無ければクライアントは通知取得に対応しない扱い)
        ...(overrides.getNotifySrvInfo !== undefined ? { getNotifySrvInfo: overrides.getNotifySrvInfo } : {}),
        searchPg: stubFn(overrides.searchPg ?? (async () => [])),
        addAutoAdd: stubFn(overrides.addAutoAdd ?? (async () => undefined)),
        chgAutoAdd: stubFn(overrides.chgAutoAdd ?? (async () => undefined)),
        delAutoAdd: stubFn(overrides.delAutoAdd ?? (async () => undefined)),
        chgProtectRecInfo: stubFn(overrides.chgProtectRecInfo ?? (async () => undefined)),
        delRecInfo: stubFn(overrides.delRecInfo ?? (async () => undefined)),
        epgCapNow: stubFn(overrides.epgCapNow ?? (async () => undefined)),
        enumRecInfoBasic: stubFn(overrides.enumRecInfoBasic ?? (async () => [])),
        getRecInfo: stubFn(overrides.getRecInfo ?? (async () => { throw new CtrlCmdError('CtrlCmd コマンド 2024 が失敗 (ret=0)'); })),
        enumAutoAdd: stubFn(overrides.enumAutoAdd ?? (async () => [])),
        enumManualAdd: stubFn(overrides.enumManualAdd ?? (async () => [])),
        enumTunerProcess: stubFn(overrides.enumTunerProcess ?? (async () => [])),
        enumTunerReserve: stubFn(overrides.enumTunerReserve ?? (async () => [])),
    };
}

// EdcbControlModel のコンストラクタ引数を全部スタブで埋める
function createModel(overrides = {}) {
    const config = {
        edcb: overrides.edcb !== undefined ? overrides.edcb : {
            url: 'http://127.0.0.1:5510',
            ctrlUrl: 'tcp://127.0.0.1:4510',
            allowControl: true,
        },
    };
    const client = createFakeClient(overrides.client ?? {});
    const logs = { info: [], error: [] };
    const deps = {
        configuration: { getConfig: () => config },
        channelDB: {
            findAll: stubFn(overrides.channelFindAll ?? (async () => [CHANNEL])),
            findId: stubFn(overrides.channelFindId ?? (async id => (id === CHANNEL.id ? CHANNEL : null))),
        },
        programDB: {
            findId: stubFn(overrides.programFindId ?? (async id => (id === PROGRAM.id ? PROGRAM : null))),
            findSchedule: stubFn(overrides.findSchedule ?? (async () => [])),
            findEventRelayProgram: stubFn(overrides.findEventRelayProgram ?? (async () => null)),
            // 一覧は番組 ID (channelId * 100000 + eventId) の主キー検索 1 回で引く。
            // 既存のケースは findEventRelayProgram で返す番組を、引かれた ID の番組として返す
            findIds: stubFn(
                overrides.findIds ??
                    (async ids => {
                        const program = await (overrides.findEventRelayProgram ?? (async () => null))();
                        return program === null ? [] : ids.map(id => ({ ...program, id }));
                    }),
            ),
        },
        clientProvider: { create: stubFn(() => client) },
        logger: {
            getLogger: () => ({
                system: {
                    info: stubFn(msg => logs.info.push(msg)),
                    warn: stubFn(),
                    error: stubFn(msg => logs.error.push(msg)),
                    debug: stubFn(),
                    fatal: stubFn(),
                },
            }),
        },
    };
    const model = new EdcbControlModel(
        deps.configuration,
        deps.channelDB,
        deps.programDB,
        deps.clientProvider,
        deps.logger,
        overrides.notification,
    );
    // 通知の監視は専用のテストでだけ有効にする (他のテストでは裏でポーリングさせない)
    model.notifyWatchEnabled = overrides.notify === true;
    return { model, client, deps, config, logs };
}

// 2 つの EdcbReserveData の差分フィールド一覧を返す (変更が指定項目以外に及ばないことの検査用)
function diffReserve(a, b) {
    const diffs = [];
    for (const key of Object.keys(a)) {
        if (key === 'recSetting') continue;
        if (!deepEqualValue(a[key], b[key])) {
            diffs.push(key);
        }
    }
    for (const key of Object.keys(a.recSetting)) {
        if (!deepEqualValue(a.recSetting[key], b.recSetting[key])) {
            diffs.push(`recSetting.${key}`);
        }
    }
    return diffs;
}

function deepEqualValue(a, b) {
    try {
        assert.deepEqual(a, b);
        return true;
    } catch (_err) {
        return false;
    }
}

// -----------------------------------------------------------------------------
// 1. ゲート (未許可なら EDCB へ一切接続しない)
// -----------------------------------------------------------------------------

test('未許可 (allowControl false) では 4 つの制御 API とも接続せずに EdcbControlNotAllowed', async () => {
    for (const edcb of [{ url: 'http://127.0.0.1:5510', ctrlUrl: 'tcp://127.0.0.1:4510', allowControl: false }]) {
        const { model, client, deps } = createModel({ edcb });
        for (const call of [
            () => model.getReserves(),
            () => model.addReserve({ programId: PROGRAM.id }),
            () => model.chgReserve(100, { priority: 3 }),
            () => model.delReserve(100),
        ]) {
            await assert.rejects(call, err => err.message === 'EdcbControlNotAllowed');
        }
        // クライアントの生成も全メソッドの呼び出しも発生しない
        assert.equal(deps.clientProvider.create.calls.length, 0);
        for (const method of ['enumReserve', 'addReserve', 'chgReserve', 'delReserve', 'enumService', 'enumPgInfoEx']) {
            assert.equal(client[method].calls.length, 0, `${method} が呼ばれている`);
        }
    }
});

test('許可されていても ctrlUrl が未設定・空白なら接続せずに EdcbIsNotConfigured', async () => {
    for (const ctrlUrl of [undefined, '', '   ']) {
        const edcb = { url: 'http://127.0.0.1:5510', allowControl: true };
        if (ctrlUrl !== undefined) {
            edcb.ctrlUrl = ctrlUrl;
        }
        const { model, deps } = createModel({ edcb });
        await assert.rejects(() => model.getReserves(), err => err.message === 'EdcbIsNotConfigured');
        await assert.rejects(() => model.addReserve({ programId: PROGRAM.id }), err => err.message === 'EdcbIsNotConfigured');
        assert.equal(deps.clientProvider.create.calls.length, 0);
    }
});

// -----------------------------------------------------------------------------
// 2. 追加の拒否条件 (すべて addReserve は呼ばれない)
// -----------------------------------------------------------------------------

test('追加: 番組が DB に無ければ EdcbControlNotFound で addReserve しない', async () => {
    const { model, client } = createModel();
    await assert.rejects(
        () => model.addReserve({ programId: 999 }),
        err => err.message.startsWith('EdcbControlNotFound:') && err.message.includes('program 999'),
    );
    assert.equal(client.addReserve.calls.length, 0);
});

test('追加: 終了済みの番組は EdcbControlBadRequest で addReserve しない', async () => {
    const ended = { ...PROGRAM, startAt: NOW - 7200000, endAt: NOW - 3600000 };
    const { model, client } = createModel({
        programFindId: async id => (id === PROGRAM.id ? ended : null),
    });
    await assert.rejects(
        () => model.addReserve({ programId: PROGRAM.id }),
        err => err.message.startsWith('EdcbControlBadRequest:') && err.message.includes('終了'),
    );
    assert.equal(client.addReserve.calls.length, 0);
});

test('追加: 番組の局が DB に無ければ EdcbControlNotFound で addReserve しない', async () => {
    const { model, client } = createModel({ channelFindId: async () => null });
    await assert.rejects(
        () => model.addReserve({ programId: PROGRAM.id }),
        err => err.message.startsWith('EdcbControlNotFound:') && err.message.includes('channel'),
    );
    assert.equal(client.addReserve.calls.length, 0);
});

test('追加: EDCB に局が無ければ EdcbControlNotFound で addReserve しない', async () => {
    const { model, client } = createModel({ client: { enumService: async () => [] } });
    await assert.rejects(
        () => model.addReserve({ programId: PROGRAM.id }),
        err => err.message.startsWith('EdcbControlNotFound:') && err.message.includes('EDCB に局がありません'),
    );
    assert.equal(client.addReserve.calls.length, 0);
});

test('追加: 番組表のイベントが一致しなければ EdcbControlNotFound で addReserve しない', async () => {
    // 別のイベント ID
    const { model: m1, client: c1 } = createModel({
        client: { enumPgInfoEx: async () => [{ serviceInfo: SERVICE, eventList: [{ ...EVENT, eid: 9999 }] }] },
    });
    await assert.rejects(
        () => m1.addReserve({ programId: PROGRAM.id }),
        err => err.message.startsWith('EdcbControlNotFound:') && err.message.includes('一致しません'),
    );
    assert.equal(c1.addReserve.calls.length, 0);

    // 同じイベント ID だが開始時刻差が 5 分超
    const { model: m2, client: c2 } = createModel({
        client: { enumPgInfoEx: async () => [{ serviceInfo: SERVICE, eventList: [{ ...EVENT, startTime: PROGRAM.startAt + FIVE_MIN_MS + 1000 }] }] },
    });
    await assert.rejects(
        () => m2.addReserve({ programId: PROGRAM.id }),
        err => err.message.startsWith('EdcbControlNotFound:'),
    );
    assert.equal(c2.addReserve.calls.length, 0);
});

test('追加: 同じ局・同じイベントの予約が既にあれば EdcbControlConflict で addReserve しない', async () => {
    const { model, client } = createModel({
        client: { enumReserve: async () => [reserveData({ reserveId: 555 })] },
    });
    await assert.rejects(
        () => model.addReserve({ programId: PROGRAM.id }),
        err => err.message.startsWith('EdcbControlConflict:') && err.message.includes('既に予約'),
    );
    assert.equal(client.addReserve.calls.length, 0);
});

// -----------------------------------------------------------------------------
// 3. 正常追加 (送信内容・返り値)
// -----------------------------------------------------------------------------

test('追加: 送信内容が仕様どおり (値は EDCB イベント優先・生値フィールドは 0/空・返り値は追加後の予約 ID)', async () => {
    let enumReserveCount = 0;
    const { model, client } = createModel({
        client: {
            enumReserve: async () => {
                enumReserveCount += 1;
                // 追加前は空、追加後は同じ局・イベントの予約がいる
                return enumReserveCount === 1 ? [] : [reserveData({ reserveId: 555 })];
            },
        },
    });

    const result = await model.addReserve({ programId: PROGRAM.id });
    assert.deepEqual(result, { reserveId: 555 });

    // 番組表の探索引数: [マスク 0, サービスキー, 開始 ±5 分の FILETIME]
    const expectedKey = (BigInt(32391) << 32n) | (BigInt(7) << 16n) | BigInt(23608);
    const expectedStart = BigInt(PROGRAM.startAt - FIVE_MIN_MS + 9 * 3600 * 1000) * 10000n + 116444736000000000n;
    const expectedEnd = BigInt(PROGRAM.startAt + FIVE_MIN_MS + 9 * 3600 * 1000) * 10000n + 116444736000000000n;
    assert.deepEqual(client.enumPgInfoEx.calls[0][0], [0n, expectedKey, expectedStart, expectedEnd]);

    // 送信された予約データ
    assert.equal(client.addReserve.calls.length, 1);
    const sent = client.addReserve.calls[0][0][0];
    assert.equal(sent.title, 'EDCB 番組');
    assert.equal(sent.startTime, PROGRAM.startAt);
    assert.equal(sent.durationSecond, 1800);
    assert.equal(sent.stationName, 'EDCB CH');
    assert.equal(sent.onid, 32391);
    assert.equal(sent.tsid, 7);
    assert.equal(sent.sid, 23608);
    assert.equal(sent.eid, 4096);
    assert.equal(sent.comment, '');
    assert.equal(sent.reserveId, 0);
    assert.equal(sent.overlapMode, 0);
    assert.equal(sent.startTimeEpg, PROGRAM.startAt);
    assert.deepEqual(sent.recSetting, baseRecSetting());
    assert.deepEqual(sent.recFileNameList, []);
    assert.equal(sent.rawByteAfterReserveId, 0);
    assert.equal(sent.rawStringAfterOverlapMode, '');
    assert.equal(sent.rawIntAfterRecSetting, 0);
    assert.equal(sent.rawTrailingInt, 0);
    assert.deepEqual(sent.rawTrailingBytes, Buffer.alloc(0));
});

test('追加: マージン指定時は useMarginFlag=true と値、未指定時は false と 0', async () => {
    const { model: m1, client: c1 } = createModel({
        client: { enumReserve: async () => [] },
    });
    await m1.addReserve({ programId: PROGRAM.id, startMarginSec: 60, endMarginSec: 120 });
    const withMargins = c1.addReserve.calls[0][0][0];
    assert.equal(withMargins.recSetting.useMarginFlag, true);
    assert.equal(withMargins.recSetting.startMargin, 60);
    assert.equal(withMargins.recSetting.endMargin, 120);

    const { model: m2, client: c2 } = createModel({ client: { enumReserve: async () => [] } });
    await m2.addReserve({ programId: PROGRAM.id });
    const withoutMargins = c2.addReserve.calls[0][0][0];
    assert.equal(withoutMargins.recSetting.useMarginFlag, false);
    assert.equal(withoutMargins.recSetting.startMargin, 0);
    assert.equal(withoutMargins.recSetting.endMargin, 0);
});

test('追加: priority / tuijyuu / pittari の指定が反映される (既定は 2 / true / false)', async () => {
    const { model, client } = createModel({ client: { enumReserve: async () => [] } });
    await model.addReserve({ programId: PROGRAM.id, priority: 5, tuijyuu: false, pittari: true });
    const sent = client.addReserve.calls[0][0][0];
    assert.equal(sent.recSetting.priority, 5);
    assert.equal(sent.recSetting.tuijyuuFlag, false);
    assert.equal(sent.recSetting.pittariFlag, true);
    assert.equal(sent.recSetting.recMode, 1);
    assert.equal(sent.recSetting.serviceMode, 0);
});

test('追加: イベントに番組長・番組名が無ければ番組の値にフォールバックし、開始時刻はイベントの値を使う', async () => {
    // 開始時刻は番組より 1 分後 (許容 5 分以内) なので一致する。番組長と番組名が無い
    const { model, client } = createModel({
        client: {
            enumReserve: async () => [],
            enumPgInfoEx: async () => [{
                serviceInfo: SERVICE,
                eventList: [{ ...EVENT, startTime: PROGRAM.startAt + 60000, hasDuration: false, durationSec: 0, shortEventName: null }],
            }],
        },
    });
    await model.addReserve({ programId: PROGRAM.id });
    const sent = client.addReserve.calls[0][0][0];
    assert.equal(sent.title, PROGRAM.name);
    assert.equal(sent.startTime, PROGRAM.startAt + 60000);
    assert.equal(sent.startTimeEpg, PROGRAM.startAt + 60000);
    assert.equal(sent.durationSecond, 1800);
});

test('追加: 追加後に同じ局・イベントの予約が見つからなければ reserveId は null', async () => {
    const { model } = createModel({ client: { enumReserve: async () => [] } });
    const result = await model.addReserve({ programId: PROGRAM.id });
    assert.deepEqual(result, { reserveId: null });
});

// -----------------------------------------------------------------------------
// 4. 変更 (指定項目以外を変えない・enabled の往復)
// -----------------------------------------------------------------------------

test('変更: 指定した項目だけが書き換わり、他のフィールドは元オブジェクトと同一', async () => {
    const original = reserveData({ recSetting: baseRecSetting({ priority: 3, recFolderList: [{ recFolder: '/rec', writePlugIn: 'Write_Default.dll', recNamePlugIn: 'RecName_Macro.dll', rawUnusedString: '', rawTrailingBytes: Buffer.alloc(0) }] }) });
    const { model, client } = createModel({ client: { enumReserve: async () => [original] } });

    await model.chgReserve(100, { priority: 5, pittari: true, startMarginSec: -30, endMarginSec: 45 });
    assert.equal(client.chgReserve.calls.length, 1);
    const sent = client.chgReserve.calls[0][0][0];
    assert.deepEqual(diffReserve(original, sent), ['recSetting.priority', 'recSetting.pittariFlag', 'recSetting.useMarginFlag', 'recSetting.startMargin', 'recSetting.endMargin']);
    assert.equal(sent.recSetting.priority, 5);
    assert.equal(sent.recSetting.pittariFlag, true);
    assert.equal(sent.recSetting.useMarginFlag, true);
    assert.equal(sent.recSetting.startMargin, -30);
    assert.equal(sent.recSetting.endMargin, 45);
});

test('変更: enabled の往復 (全モード 0〜4 で無効化して元に戻る)', async () => {
    const disableMap = { 0: 9, 1: 5, 2: 6, 3: 7, 4: 8 };
    for (const mode of [0, 1, 2, 3, 4]) {
        const original = reserveData({ recSetting: baseRecSetting({ recMode: mode }) });
        const { model, client } = createModel({ client: { enumReserve: async () => [original] } });

        await model.chgReserve(100, { enabled: false });
        assert.equal(client.chgReserve.calls[0][0][0].recSetting.recMode, disableMap[mode], `モード ${mode} の無効化`);

        await model.chgReserve(100, { enabled: true });
        assert.equal(client.chgReserve.calls[1][0][0].recSetting.recMode, mode, `モード ${mode} への復元`);
    }
});

test('変更: 無効な予約の有効化は逆変換で元のモードに戻る (5→1 / 6→2 / 7→3 / 8→4 / 9→0)', async () => {
    const enableMap = { 5: 1, 6: 2, 7: 3, 8: 4, 9: 0 };
    for (const mode of [5, 6, 7, 8, 9]) {
        const original = reserveData({ recSetting: baseRecSetting({ recMode: mode }) });
        const { model, client } = createModel({ client: { enumReserve: async () => [original] } });
        await model.chgReserve(100, { enabled: true });
        assert.equal(client.chgReserve.calls[0][0][0].recSetting.recMode, enableMap[mode]);
    }
});

test('変更: 指定された enabled が現状と同じなら recMode は変えない', async () => {
    const { model, client } = createModel({ client: { enumReserve: async () => [reserveData({ recSetting: baseRecSetting({ recMode: 2 }) })] } });
    await model.chgReserve(100, { enabled: true, priority: 4 });
    const sent = client.chgReserve.calls[0][0][0];
    assert.equal(sent.recSetting.recMode, 2);
    assert.equal(sent.recSetting.priority, 4);
});

test('変更: useDefaultMargin:true は useMarginFlag=false にする', async () => {
    const original = reserveData({ recSetting: baseRecSetting({ useMarginFlag: true, startMargin: 60, endMargin: 60 }) });
    const { model, client } = createModel({ client: { enumReserve: async () => [original] } });
    await model.chgReserve(100, { useDefaultMargin: true });
    const sent = client.chgReserve.calls[0][0][0];
    assert.equal(sent.recSetting.useMarginFlag, false);
    // マージンの値自体は据え置き (フラグで無効化される)
    assert.equal(sent.recSetting.startMargin, 60);
    assert.equal(sent.recSetting.endMargin, 60);
});

test('変更: 予約が無ければ EdcbControlNotFound で chgReserve しない', async () => {
    const { model, client } = createModel({ client: { enumReserve: async () => [reserveData({ reserveId: 999 })] } });
    await assert.rejects(
        () => model.chgReserve(100, { priority: 3 }),
        err => err.message.startsWith('EdcbControlNotFound:') && err.message.includes('reserve 100'),
    );
    assert.equal(client.chgReserve.calls.length, 0);
});

// -----------------------------------------------------------------------------
// 5. 削除
// -----------------------------------------------------------------------------

test('削除: 予約が無ければ EdcbControlNotFound で delReserve しない', async () => {
    const { model, client } = createModel({ client: { enumReserve: async () => [] } });
    await assert.rejects(
        () => model.delReserve(100),
        err => err.message.startsWith('EdcbControlNotFound:') && err.message.includes('reserve 100'),
    );
    assert.equal(client.delReserve.calls.length, 0);
});

test('削除: 存在確認後に delReserve([id]) を呼ぶ', async () => {
    const { model, client } = createModel({ client: { enumReserve: async () => [reserveData({ reserveId: 100 })] } });
    await model.delReserve(100);
    assert.deepEqual(client.delReserve.calls[0][0], [100]);
});

// -----------------------------------------------------------------------------
// 6. 入力検証
// -----------------------------------------------------------------------------

test('追加: 優先度が 1〜5 の整数でなければ EdcbControlBadRequest', async () => {
    for (const priority of [0, 6, 1.5, '2', null]) {
        const { model, client } = createModel({ client: { enumReserve: async () => [] } });
        await assert.rejects(
            () => model.addReserve({ programId: PROGRAM.id, priority }),
            err => err.message.startsWith('EdcbControlBadRequest:') && err.message.includes('priority'),
        );
        assert.equal(client.addReserve.calls.length, 0);
    }
});

test('追加: マージンは -3600〜3600 の整数で、片側だけの指定は EdcbControlBadRequest', async () => {
    for (const margins of [
        { startMarginSec: -3601, endMarginSec: 0 },
        { startMarginSec: 0, endMarginSec: 3601 },
        { startMarginSec: 0.5, endMarginSec: 0 },
        { startMarginSec: 60 },
        { endMarginSec: 60 },
    ]) {
        const { model, client } = createModel({ client: { enumReserve: async () => [] } });
        await assert.rejects(
            () => model.addReserve({ programId: PROGRAM.id, ...margins }),
            err => err.message.startsWith('EdcbControlBadRequest:'),
        );
        assert.equal(client.addReserve.calls.length, 0);
    }
});

test('追加: programId が正の整数でなければ EdcbControlBadRequest', async () => {
    for (const programId of [0, -1, 1.5, '500', null]) {
        const { model, client } = createModel({ client: { enumReserve: async () => [] } });
        await assert.rejects(
            () => model.addReserve({ programId }),
            err => err.message.startsWith('EdcbControlBadRequest:') && err.message.includes('programId'),
        );
        assert.equal(client.addReserve.calls.length, 0);
    }
});

test('変更: 優先度・マージン・真偽値の検証が追加と同じ', async () => {
    const { model: m1, client: c1 } = createModel({ client: { enumReserve: async () => [reserveData()] } });
    await assert.rejects(
        () => m1.chgReserve(100, { priority: 0 }),
        err => err.message.startsWith('EdcbControlBadRequest:'),
    );
    assert.equal(c1.chgReserve.calls.length, 0);

    const { model: m2, client: c2 } = createModel({ client: { enumReserve: async () => [reserveData()] } });
    await assert.rejects(
        () => m2.chgReserve(100, { startMarginSec: 60 }),
        err => err.message.startsWith('EdcbControlBadRequest:'),
    );
    assert.equal(c2.chgReserve.calls.length, 0);

    const { model: m3, client: c3 } = createModel({ client: { enumReserve: async () => [reserveData()] } });
    await assert.rejects(
        () => m3.chgReserve(100, { enabled: 'true' }),
        err => err.message.startsWith('EdcbControlBadRequest:') && err.message.includes('enabled'),
    );
    assert.equal(c3.chgReserve.calls.length, 0);
});

// -----------------------------------------------------------------------------
// 7. 直列キュー (同時実行による二重予約を防ぐ)
// -----------------------------------------------------------------------------

test('追加は 1 本の直列キューで実行され、最初の追加が終わるまで 2 番目の追加が始まらない', async () => {
    const { model, client } = createModel({ client: { enumReserve: async () => [] } });
    const order = [];
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    client.addReserve = stubFn(async () => {
        order.push('add:start');
        await gate;
        order.push('add:end');
    });

    const p1 = model.addReserve({ programId: PROGRAM.id });
    const p2 = model.addReserve({ programId: PROGRAM.id });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(order, ['add:start'], '2 番目の追加が先に始まっている');

    release();
    await Promise.all([p1, p2]);
    assert.deepEqual(order, ['add:start', 'add:end', 'add:start', 'add:end']);
});

// -----------------------------------------------------------------------------
// 8. 通信失敗の扱い・ログ
// -----------------------------------------------------------------------------

test('CtrlCmdError は EdcbRequestFailed: ... に包まれる (ハンドラは 502 へ振り分ける)', async () => {
    const { model } = createModel({
        client: { enumReserve: async () => { throw new CtrlCmdError('接続拒否'); } },
    });
    await assert.rejects(
        () => model.getReserves(),
        err => err.message === 'EdcbRequestFailed: 接続拒否',
    );
});

test('追加・変更・削除の成功と失敗を reserveId / programId 付きでシステムログに残す', async () => {
    const { model, logs } = createModel({
        client: {
            enumReserve: async () => [],
        },
    });
    await model.addReserve({ programId: PROGRAM.id });
    assert.ok(logs.info.some(line => line.includes('programId=500') && line.includes('reserveId=null')));

    await assert.rejects(() => model.addReserve({ programId: 999 }));
    assert.ok(logs.error.some(line => line.includes('add failed') && line.includes('programId=999')));

    const { model: m2, client: c2, logs: logs2 } = createModel({ client: { enumReserve: async () => [reserveData({ reserveId: 100 })] } });
    await m2.chgReserve(100, { priority: 3 });
    assert.ok(logs2.info.some(line => line.includes('reserveId=100')));
    await assert.rejects(() => m2.delReserve(101));
    assert.ok(logs2.error.some(line => line.includes('delete failed') && line.includes('reserveId=101')));
    assert.equal(c2.chgReserve.calls.length, 1);
});

// -----------------------------------------------------------------------------
// 9. 予約一覧のマッピング
// -----------------------------------------------------------------------------

test('一覧: channelId / programId / enabled / マージンが仕様どおり映射される', async () => {
    const { model } = createModel({
        client: {
            enumReserve: async () => [
                reserveData({
                    reserveId: 100,
                    recSetting: baseRecSetting({ useMarginFlag: true, startMargin: 60, endMargin: 120, recMode: 5, priority: 4, tuijyuuFlag: false, pittariFlag: true }),
                    comment: 'メモ',
                    overlapMode: 1,
                }),
            ],
        },
        findEventRelayProgram: async () => PROGRAM,
    });

    const { reserves } = await model.getReserves();
    assert.equal(reserves.length, 1);
    const item = reserves[0];
    assert.equal(item.reserveId, 100);
    assert.equal(item.startAt, PROGRAM.startAt);
    assert.equal(item.endAt, PROGRAM.startAt + 1800 * 1000);
    assert.equal(item.stationName, 'EDCB CH');
    assert.equal(item.channelId, CHANNEL.id);
    assert.equal(item.programId, CHANNEL.id * 100000 + EVENT.eid);
    assert.equal(item.enabled, false); // recMode 5 は無効
    assert.equal(item.priority, 4);
    assert.equal(item.tuijyuu, false);
    assert.equal(item.pittari, true);
    assert.equal(item.startMarginSec, 60);
    assert.equal(item.endMarginSec, 120);
    assert.equal(item.comment, 'メモ');
    assert.equal(item.overlapMode, 1);
});

test('一覧: マージンフラグがfalseなら null、局が引けなければ channelId / programId とも null', async () => {
    const { model } = createModel({
        client: { enumReserve: async () => [reserveData({ recSetting: baseRecSetting({ useMarginFlag: false, startMargin: 60, endMargin: 120 }) })] },
        findEventRelayProgram: async () => PROGRAM,
    });
    const { reserves } = await model.getReserves();
    assert.equal(reserves[0].startMarginSec, null);
    assert.equal(reserves[0].endMarginSec, null);

    const { model: m2 } = createModel({
        client: { enumReserve: async () => [reserveData()] },
        channelFindAll: async () => [],
        findEventRelayProgram: async () => PROGRAM,
    });
    const { reserves: reserves2 } = await m2.getReserves();
    assert.equal(reserves2[0].channelId, null);
    assert.equal(reserves2[0].programId, null);
});

test('一覧: eid が 65535 や開始時刻差が 5 分超の番組は programId にならない', async () => {
    const { model } = createModel({
        client: { enumReserve: async () => [reserveData({ eid: 65535 })] },
        findEventRelayProgram: async () => PROGRAM,
    });
    const { reserves } = await model.getReserves();
    assert.equal(reserves[0].programId, null);

    const { model: m2 } = createModel({
        client: { enumReserve: async () => [reserveData()] },
        findEventRelayProgram: async () => ({ ...PROGRAM, startAt: PROGRAM.startAt + FIVE_MIN_MS + 1000 }),
    });
    const { reserves: reserves2 } = await m2.getReserves();
    assert.equal(reserves2[0].programId, null);
});

// -----------------------------------------------------------------------------
// 10. クライアントプロバイダ (設定の読み直しと検証)
// -----------------------------------------------------------------------------

test('プロバイダ: 設定どおりの接続先でクライアントを作り、未設定・不正な接続先は拒否する', () => {
    const provider = new EdcbCtrlCmdClientProvider({
        getConfig: () => ({ edcb: { ctrlUrl: 'tcp://127.0.0.1:4510' } }),
    });
    const client = provider.create();
    assert.equal(typeof client.enumReserve, 'function');
    assert.equal(typeof client.addReserve, 'function');

    assert.throws(
        () => new EdcbCtrlCmdClientProvider({ getConfig: () => ({}) }).create(),
        err => err.message === 'EdcbIsNotConfigured',
    );
    assert.throws(
        () => new EdcbCtrlCmdClientProvider({ getConfig: () => ({ edcb: { ctrlUrl: 'http://127.0.0.1:4510' } }) }).create(),
        err => err.message === 'EdcbUrlIsInvalid',
    );
});

test('接続拒否などの CtrlCmdError でない通信失敗も EdcbRequestFailed (502) になる', async () => {
    const { model } = createModel();
    const net = require('node:net');
    const server = net.createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    await new Promise(resolve => server.close(resolve));
    const { CtrlCmdClient } = require('../../dist/model/api/edcb/ctrlcmd/CtrlCmdClient');
    model.clientProvider = { create: () => new CtrlCmdClient({ host: '127.0.0.1', port }) };

    await assert.rejects(model.delReserve(1), /^Error: EdcbRequestFailed: .*ECONNREFUSED/);
});

test('allowControl 未設定は既定で許可 (ctrlUrl があるときだけ)。ctrlUrl が無ければ EdcbIsNotConfigured', async () => {
    const { model, deps } = createModel({ edcb: { url: 'http://127.0.0.1:5510' } });
    await assert.rejects(() => model.getReserves(), err => err.message === 'EdcbIsNotConfigured');
    assert.equal(deps.clientProvider.create.calls.length, 0);

    const { model: model2 } = createModel({ edcb: { url: 'http://127.0.0.1:5510', ctrlUrl: 'tcp://127.0.0.1:4510' } });
    await model2.getReserves();
});

test('一覧: 予約が多くても番組の検索は主キー検索 1 回 (予約ごとの個別検索をしない)', async () => {
    const reserves = [1, 2, 3, 4, 5].map(n => reserveData({ reserveId: 200 + n, eid: 5000 + n }));
    const { model, deps } = createModel({
        client: { enumReserve: async () => reserves },
        findEventRelayProgram: async () => PROGRAM,
    });
    const result = await model.getReserves();
    assert.equal(result.reserves.length, 5);
    assert.equal(deps.programDB.findIds.calls.length, 1);
    assert.deepEqual(deps.programDB.findIds.calls[0][0].sort(), [1, 2, 3, 4, 5].map(n => CHANNEL.id * 100000 + 5000 + n));
    assert.equal(deps.programDB.findEventRelayProgram.calls.length, 0);
    assert.deepEqual(result.reserves.map(r => r.programId), [1, 2, 3, 4, 5].map(n => CHANNEL.id * 100000 + 5000 + n));
});

// -----------------------------------------------------------------------------
// 一覧のキャッシュ (連続リクエストで EDCB へ問い合わせ直さない)
// -----------------------------------------------------------------------------

test('キャッシュ: TTL 内の連続した一覧取得は EDCB への問い合わせ 1 回で済む', async () => {
    const { model, client } = createModel({ client: { enumReserve: async () => [reserveData({ reserveId: 100 })] } });
    const a = await model.getReserves();
    const b = await model.getReserves();
    const c = await model.getReserves();
    assert.equal(client.enumReserve.calls.length, 1);
    assert.deepEqual(b, a);
    assert.deepEqual(c, a);
    // 返した配列を変えてもキャッシュは壊れない
    a.reserves.length = 0;
    assert.equal((await model.getReserves()).reserves.length, 1);
});

test('キャッシュ: 同時に来た取得は問い合わせを共有する', async () => {
    let release;
    const gate = new Promise(resolve => (release = resolve));
    const { model, client } = createModel({
        client: {
            enumReserve: async () => {
                await gate;
                return [reserveData({ reserveId: 100 })];
            },
        },
    });
    const all = Promise.all([model.getReserves(), model.getReserves(), model.getReserves()]);
    release();
    const results = await all;
    assert.equal(client.enumReserve.calls.length, 1);
    assert.equal(results.every(r => r.reserves.length === 1), true);
});

test('キャッシュ: TTL を過ぎたら取り直す', async () => {
    const { model, client } = createModel({ client: { enumReserve: async () => [reserveData({ reserveId: 100 })] } });
    model.reservesCacheTtlMs = 0;
    await model.getReserves();
    await model.getReserves();
    assert.equal(client.enumReserve.calls.length, 2);
});

test('キャッシュ: 追加・変更・削除のあとは必ず取り直す (書き込みで破棄)', async () => {
    let reserves = [reserveData({ reserveId: 100 })];
    const { model, client } = createModel({
        client: {
            enumReserve: async () => reserves,
            chgReserve: async () => undefined,
            delReserve: async () => {
                reserves = [];
            },
        },
    });
    assert.equal((await model.getReserves()).reserves.length, 1);
    const before = client.enumReserve.calls.length;

    await model.chgReserve(100, { priority: 3 });
    const afterChg = client.enumReserve.calls.length;
    assert.ok(afterChg > before);
    await model.getReserves();
    await model.getReserves();
    const afterRead = client.enumReserve.calls.length;
    assert.equal(afterRead - afterChg, 1); // 1 回目だけ問い合わせ、2 回目はキャッシュ

    await model.delReserve(100);
    assert.equal((await model.getReserves()).reserves.length, 0);
});

test('キャッシュ: 失敗はキャッシュしない。未許可は接続もキャッシュも使わない', async () => {
    let fail = true;
    const { model, client } = createModel({
        client: {
            enumReserve: async () => {
                if (fail) throw new Error('ECONNREFUSED');
                return [reserveData({ reserveId: 100 })];
            },
        },
    });
    await assert.rejects(() => model.getReserves(), err => err.message.startsWith('EdcbRequestFailed'));
    fail = false;
    assert.equal((await model.getReserves()).reserves.length, 1);
    assert.equal(client.enumReserve.calls.length, 2);

    const denied = createModel({ edcb: { url: 'http://127.0.0.1:5510', ctrlUrl: 'tcp://127.0.0.1:4510', allowControl: false } });
    await assert.rejects(() => denied.model.getReserves(), err => err.message === 'EdcbControlNotAllowed');
    assert.equal(denied.client.enumReserve.calls.length, 0);
});

// -----------------------------------------------------------------------------
// 通知の監視 (EDCB の「予約情報が更新された」通知でキャッシュを破棄する)
// -----------------------------------------------------------------------------

const flush = () => new Promise(resolve => setImmediate(resolve));

/** 通知の待ちを手で解く偽のクライアント。poll(0) は現在値、poll(n) はテストが resolve するまで待つ */
const createNotifyClient = ({ initialCount = 5, failInitial = false } = {}) => {
    const waits = [];
    const calls = [];
    const getNotifySrvInfo = (target, timeoutMs) => {
        calls.push({ target, timeoutMs });
        if (target === 0) {
            return failInitial ? Promise.reject(new Error('boom')) : Promise.resolve({ notifyId: 100, count: initialCount, param1: 0 });
        }
        return new Promise(resolve => waits.push(resolve));
    };
    return { calls, waits, getNotifySrvInfo };
};

test('通知: 更新通知が来るまで一覧はキャッシュされ (TTL が長い)、来たら取り直す', async () => {
    const notify = createNotifyClient();
    const { model, client } = createModel({ notify: true, client: { enumReserve: async () => [reserveData({ reserveId: 100 })], getNotifySrvInfo: notify.getNotifySrvInfo } });
    model.reservesCacheTtlMs = 0; // 通知が無ければ毎回取り直す設定にして、通知の効果だけを見る
    await model.getReserves();
    await flush();
    await flush();
    assert.equal(notify.calls[0].target, 0); // 現在値に合わせる
    assert.equal(notify.calls[1].target, 5); // 以降は続きを待つ

    const base = client.enumReserve.calls.length;
    await model.getReserves(); // 監視が正常なので長く持つ (取り直さない)
    await model.getReserves();
    assert.ok(client.enumReserve.calls.length - base <= 1);
    const afterFill = client.enumReserve.calls.length;
    await model.getReserves();
    assert.equal(client.enumReserve.calls.length, afterFill);

    // 予約情報の更新通知 → 破棄されて次は取り直す
    notify.waits[0]({ notifyId: 2, count: 6 });
    await flush();
    await model.getReserves();
    assert.equal(client.enumReserve.calls.length, afterFill + 1);
    // 続けて次のカウントから待つ
    assert.equal(notify.calls[notify.calls.length - 1].target, 6);
});

test('通知: 予約情報以外の通知ではキャッシュを破棄しない', async () => {
    const notify = createNotifyClient();
    const { model, client } = createModel({ notify: true, client: { enumReserve: async () => [reserveData({ reserveId: 100 })], getNotifySrvInfo: notify.getNotifySrvInfo } });
    model.reservesCacheTtlMs = 0;
    await model.getReserves();
    await flush();
    await flush();
    await model.getReserves();
    const base = client.enumReserve.calls.length;
    notify.waits[0]({ notifyId: 100, count: 6 }); // SRV_STATUS
    await flush();
    await model.getReserves();
    assert.equal(client.enumReserve.calls.length, base);
});

test('通知: 待ちがタイムアウト (null) でも続けて待つ。通知の取得に失敗したら短い TTL に戻る', async () => {
    const notify = createNotifyClient();
    const { model, client } = createModel({ notify: true, client: { enumReserve: async () => [reserveData({ reserveId: 100 })], getNotifySrvInfo: notify.getNotifySrvInfo } });
    model.reservesCacheTtlMs = 0;
    await model.getReserves();
    await flush();
    await flush();
    notify.waits[0](null); // 変更なしのまま待ち時間が過ぎた
    await flush();
    assert.equal(notify.calls[notify.calls.length - 1].target, 5); // 同じカウントで再び待つ

    const failing = createNotifyClient({ failInitial: true });
    const { model: m2, client: c2 } = createModel({ notify: true, client: { enumReserve: async () => [reserveData({ reserveId: 100 })], getNotifySrvInfo: failing.getNotifySrvInfo } });
    m2.reservesCacheTtlMs = 0;
    await m2.getReserves();
    await flush();
    await flush();
    await m2.getReserves();
    await m2.getReserves();
    assert.equal(c2.enumReserve.calls.length, 3); // 監視が使えないので TTL 0 のとおり毎回取り直す
});

test('通知: 通知取得に対応しないクライアントでも一覧は取れる', async () => {
    const { model } = createModel({ notify: true });
    assert.equal((await model.getReserves()).reserves.length, 0);
    await flush();
});

// -----------------------------------------------------------------------------
// EDCB の動作状況 (通知の記録と起動中のチューナーの状態)
// -----------------------------------------------------------------------------

const notifyInfo = (notifyId, count, extra = {}) => ({ notifyId, count, time: NOW, param1: 0, param2: 0, param4: '', param5: '', param6: '', ...extra });

test('動作状況: 通知を新しい順に記録し、目立たない種類は minor、失敗メッセージは error で返す', async () => {
    const notify = createNotifyClient();
    const { model, logs } = createModel({ notify: true, client: { getNotifySrvInfo: notify.getNotifySrvInfo } });
    await model.getActivity();
    await flush();
    await flush();

    notify.waits[0](notifyInfo(102, 6, { param4: '録画開始 ニュース' }));
    await flush();
    notify.waits[1](notifyInfo(2, 7)); // 予約情報の更新
    await flush();
    notify.waits[2](notifyInfo(103, 8, { param4: 'チューナーのオープンに失敗しました' }));
    await flush();

    const { events, watching } = await model.getActivity();
    assert.equal(watching, true);
    assert.deepEqual(
        events.map(e => [e.count, e.kind, e.level, e.minor]),
        [
            [8, '録画の終了', 'error', false],
            [7, '予約情報の更新', 'info', true],
            [6, '録画の開始', 'info', false],
        ],
    );
    assert.equal(events[0].message, 'チューナーのオープンに失敗しました');
    // 失敗はシステムログにも残る
    assert.ok(logs.error.some(m => m.includes('チューナーのオープンに失敗しました')));
});

test('動作状況: 状態の変化 (100) と現在値から 通常 / 録画中 / EPG 取得中 を返す', async () => {
    const notify = createNotifyClient();
    const { model } = createModel({ notify: true, client: { getNotifySrvInfo: notify.getNotifySrvInfo } });
    await model.getActivity();
    await flush();
    await flush();
    assert.equal((await model.getActivity()).serverStatus, 'normal');
    notify.waits[0](notifyInfo(100, 6, { param1: 2 }));
    await flush();
    assert.equal((await model.getActivity()).serverStatus, 'epgcap');
});

test('動作状況: 起動中のチューナーに、チューナー名と今録画している予約を付ける。録画中のチューナーがあれば録画中', async () => {
    const running = reserveData({ reserveId: 100, startTime: NOW - 600000, durationSecond: 3600, title: '録画中の番組', stationName: 'EDCB CH' });
    const later = reserveData({ reserveId: 101, startTime: NOW + 3600000 });
    const { model, deps } = createModel({
        client: {
            enumReserve: async () => [running, later],
            enumTunerProcess: async () => [
                { tunerId: 3, processId: 10, drop: 12n, scramble: 3n, signalLevel: 23.456, space: 0, ch: 13, onid: 1, tsid: 2, recFlag: true, epgCapFlag: false },
                { tunerId: 4, processId: 11, drop: 0n, scramble: 0n, signalLevel: 0, space: 0, ch: 14, onid: 1, tsid: 3, recFlag: false, epgCapFlag: true },
            ],
            enumTunerReserve: async () => [
                { tunerId: 3, tunerName: 'BonDriver_A.dll', reserveIds: [100, 101] },
                { tunerId: 4, tunerName: 'BonDriver_B.dll', reserveIds: [] },
            ],
        },
    });
    const { tuners, serverStatus } = await model.getActivity();
    assert.equal(serverStatus, 'recording');
    assert.equal(tuners.length, 2);
    assert.deepEqual(
        { id: tuners[0].tunerId, name: tuners[0].tunerName, rec: tuners[0].recording, drop: tuners[0].drop, scr: tuners[0].scramble, sig: tuners[0].signalLevel, rid: tuners[0].reserveId, title: tuners[0].title },
        { id: 3, name: 'BonDriver_A.dll', rec: true, drop: 12, scr: 3, sig: 23.46, rid: 100, title: '録画中の番組' },
    );
    assert.equal(tuners[1].epgCap, true);
    assert.equal(tuners[1].reserveId, null);
    // 短時間キャッシュ: 続けて呼んでも問い合わせは増えない
    await model.getActivity();
    assert.equal(deps.clientProvider.create.calls.length >= 1, true);
});

test('動作状況: 起動中のチューナーが無ければ割り当ての問い合わせはしない。未許可は接続しない', async () => {
    const { model, client } = createModel();
    const result = await model.getActivity();
    assert.deepEqual(result.tuners, []);
    assert.equal(client.enumTunerReserve.calls.length, 0);

    const denied = createModel({ edcb: { url: 'http://127.0.0.1:5510', ctrlUrl: 'tcp://127.0.0.1:4510', allowControl: false } });
    await assert.rejects(() => denied.model.getActivity(), err => err.message === 'EdcbControlNotAllowed');
    assert.equal(denied.deps.clientProvider.create.calls.length, 0);
});

test('通知の監視は startNotifyWatch で始まり、制御が無効・接続先なしなら始まらない', async () => {
    const notify = createNotifyClient();
    const { model } = createModel({ notify: true, client: { getNotifySrvInfo: notify.getNotifySrvInfo } });
    model.startNotifyWatch();
    await flush();
    await flush();
    assert.equal(notify.calls[0].target, 0);

    const off = createNotifyClient();
    const a = createModel({ notify: true, edcb: { url: 'http://x', ctrlUrl: 'tcp://127.0.0.1:4510', allowControl: false }, client: { getNotifySrvInfo: off.getNotifySrvInfo } });
    a.model.startNotifyWatch();
    const b = createModel({ notify: true, edcb: { url: 'http://x' }, client: { getNotifySrvInfo: off.getNotifySrvInfo } });
    b.model.startNotifyWatch();
    await flush();
    assert.equal(off.calls.length, 0);
});

// -----------------------------------------------------------------------------
// 録画結果・自動予約 (EDCB の録画済み情報と自動予約。読み取り専用)
// -----------------------------------------------------------------------------

const recInfo = (id, overrides = {}) => ({
    id,
    recFilePath: `F:\\EDCB\\2026121208${id}_番組.ts`,
    title: `番組${id}`,
    startTime: NOW - id * 3600000,
    durationSec: 1800,
    serviceName: 'EDCB CH',
    onid: 32391,
    tsid: 7,
    sid: 23608,
    eid: 1,
    drops: 0n,
    scrambles: 0n,
    recStatus: 1,
    startTimeEpg: NOW,
    comment: '録画終了',
    programInfo: '',
    errInfo: '',
    protectFlag: false,
    ...overrides,
});

test('録画結果: 新しい順で、状態ごとの分類 (正常 / 注意 / 失敗) と件数を返す', async () => {
    const list = [
        recInfo(1),
        recInfo(2, { recStatus: 7, comment: 'チューナー不足のため失敗しました', drops: 12n }),
        recInfo(3, { recStatus: 11, comment: '録画終了（空き容量不足で別フォルダへの保存が発生）' }),
        recInfo(4, { recStatus: 12, comment: '録画開始処理に失敗しました' }),
    ];
    const { model, client } = createModel({ client: { enumRecInfoBasic: async () => list } });
    const result = await model.getRecResults();
    assert.deepEqual(result.results.map(r => r.id), [1, 2, 3, 4]); // startTime が新しい順 (id が小さいほど新しい)
    assert.equal(result.allCount, 4);
    assert.equal(result.errorCount, 2);
    assert.equal(result.warnCount, 1);
    const failed = result.results.find(r => r.id === 2);
    assert.deepEqual(
        { level: failed.level, label: failed.statusLabel, drops: failed.drops, file: failed.fileName, end: failed.endAt - failed.startAt },
        { level: 'error', label: 'チューナー不足', drops: 12, file: '20261212082_番組.ts', end: 1800000 },
    );
    assert.equal(result.results.find(r => r.id === 3).level, 'warn');
    // 絞り込み: error のみ / 注意と失敗
    assert.deepEqual((await model.getRecResults({ filter: 'error' })).results.map(r => r.id), [2, 4]);
    assert.deepEqual((await model.getRecResults({ filter: 'problem' })).results.map(r => r.id), [2, 3, 4]);
    assert.equal((await model.getRecResults({ filter: 'problem' })).total, 3);
    // ページング
    const page = await model.getRecResults({ limit: 2, offset: 1 });
    assert.deepEqual(page.results.map(r => r.id), [2, 3]);
    assert.equal(page.total, 4);
    // 続けて取ってもキャッシュで EDCB への問い合わせは 1 回
    assert.equal(client.enumRecInfoBasic.calls.length, 1);
});

test('録画結果: 録画済み情報の更新通知 (3) で取り直す。予約の更新通知では取り直さない', async () => {
    const notify = createNotifyClient();
    let list = [recInfo(1)];
    const { model, client } = createModel({ notify: true, client: { enumRecInfoBasic: async () => list, getNotifySrvInfo: notify.getNotifySrvInfo } });
    await model.getRecResults();
    await flush();
    await flush();
    await model.getRecResults();
    const base = client.enumRecInfoBasic.calls.length;
    assert.ok(base <= 2);
    await model.getRecResults();
    assert.equal(client.enumRecInfoBasic.calls.length, base);

    notify.waits[0](notifyInfo(2, 6)); // 予約情報の更新 → 録画結果は変わらない
    await flush();
    await model.getRecResults();
    assert.equal(client.enumRecInfoBasic.calls.length, base);

    list = [recInfo(1), recInfo(2)];
    notify.waits[1](notifyInfo(3, 7)); // 録画済み情報の更新
    await flush();
    assert.equal((await model.getRecResults()).allCount, 2);
});

test('録画結果の詳細: ドロップログと番組情報を返す。EDCB に無ければ 404、不正な ID は 400', async () => {
    const { model } = createModel({ client: { getRecInfo: async id => recInfo(id, { errInfo: 'Drop:5 Scramble:0 Signal: 67.00', programInfo: '番組情報' }) } });
    const detail = await model.getRecResult(9);
    assert.equal(detail.errInfo, 'Drop:5 Scramble:0 Signal: 67.00');
    assert.equal(detail.programInfo, '番組情報');
    assert.equal(detail.id, 9);

    const missing = createModel();
    await assert.rejects(() => missing.model.getRecResult(9), err => err.message.startsWith('EdcbControlNotFound'));
    await assert.rejects(() => missing.model.getRecResult(-1), err => err.message.startsWith('EdcbControlBadRequest'));
    await assert.rejects(() => missing.model.getRecResult(1.5), err => err.message.startsWith('EdcbControlBadRequest'));
});

test('自動予約: EPG 自動予約と曜日指定の自動予約を画面向けに返し、更新通知 (4/5) で取り直す', async () => {
    const recSetting = baseRecSetting({ priority: 3, recMode: 1 });
    const autoAdds = [
        autoAddData(1, { andKey: 'ニュース', notKey: '再', regExp: true, titleOnly: true, serviceKeys: [1n, 2n], contentCount: 3, recSetting, addCount: 5 }),
        autoAddData(2, { andKey: '', notKey: '', keyDisabled: true, regExp: false, titleOnly: false, serviceKeys: [], dateCount: 7, aimai: true, recSetting: baseRecSetting({ recMode: 5 }), addCount: 0 }),
    ];
    const manualAdds = [{ dataId: 9, dayOfWeekFlag: 0b0100010, startTime: 3600, durationSecond: 1800, title: '定例', stationName: 'EDCB CH', onid: 1, tsid: 2, sid: 3, recSetting }];
    const notify = createNotifyClient();
    const { model, client } = createModel({ notify: true, client: { enumAutoAdd: async () => autoAdds, enumManualAdd: async () => manualAdds, getNotifySrvInfo: notify.getNotifySrvInfo } });
    const result = await model.getAutoAdds();
    assert.equal(result.autoAdds.length, 2);
    assert.deepEqual(
        { id: result.autoAdds[0].id, kw: result.autoAdds[0].keyword, not: result.autoAdds[0].notKeyword, svc: result.autoAdds[0].serviceCount, cnt: result.autoAdds[0].addCount, prio: result.autoAdds[0].priority, en: result.autoAdds[0].recEnabled, re: result.autoAdds[0].regExp },
        { id: 1, kw: 'ニュース', not: '再', svc: 2, cnt: 5, prio: 3, en: true, re: true },
    );
    assert.equal(result.autoAdds[1].disabled, true);
    assert.equal(result.autoAdds[1].recEnabled, false); // recMode 5 は無効
    assert.deepEqual(result.manualAdds[0].daysOfWeek, [1, 5]); // 月・金
    assert.equal(result.manualAdds[0].startSec, 3600);

    await flush();
    await flush();
    await model.getAutoAdds(); // 通知の同期のあとで取り直したものをキャッシュする
    const calls = client.enumAutoAdd.calls.length;
    await model.getAutoAdds();
    assert.equal(client.enumAutoAdd.calls.length, calls); // キャッシュ
    notify.waits[0](notifyInfo(4, 6)); // 自動予約の更新
    await flush();
    await model.getAutoAdds();
    assert.equal(client.enumAutoAdd.calls.length, calls + 1);
});

test('録画結果・自動予約: 未許可は接続しない', async () => {
    const denied = createModel({ edcb: { url: 'http://127.0.0.1:5510', ctrlUrl: 'tcp://127.0.0.1:4510', allowControl: false } });
    await assert.rejects(() => denied.model.getRecResults(), err => err.message === 'EdcbControlNotAllowed');
    await assert.rejects(() => denied.model.getRecResult(1), err => err.message === 'EdcbControlNotAllowed');
    await assert.rejects(() => denied.model.getAutoAdds(), err => err.message === 'EdcbControlNotAllowed');
    assert.equal(denied.deps.clientProvider.create.calls.length, 0);
});

// -----------------------------------------------------------------------------
// 録画結果の通知・直近の要約・チューナーの時間割
// -----------------------------------------------------------------------------

const dispatcherStub = () => {
    const calls = [];
    return { calls, dispatch: async (type, payload) => { calls.push({ type, payload }); return 1; } };
};

test('録画結果の通知: 起動時は基準を決めるだけ。録画済み情報の更新通知のあと、増えた失敗・注意だけを通知先へ送る', async () => {
    const notification = dispatcherStub();
    const notify = createNotifyClient();
    let list = [recInfo(5, { startTime: NOW - 7200000 })];
    const { model } = createModel({ notify: true, notification, client: { enumRecInfoBasic: async () => list, getNotifySrvInfo: notify.getNotifySrvInfo } });
    await model.getActivity();
    await flush();
    await flush();
    await flush();
    assert.deepEqual(notification.calls, []); // 起動時は通知しない (過去の失敗を通知しない)

    list = [
        ...list,
        recInfo(6, { startTime: NOW - 3600000, recStatus: 7, comment: 'チューナー不足のため失敗しました' }),
        recInfo(7, { startTime: NOW - 3000000, recStatus: 11, comment: '別フォルダ' }),
        recInfo(8, { startTime: NOW - 2400000 }), // 正常
    ];
    notify.waits[0](notifyInfo(3, 6)); // 録画済み情報の更新
    await flush();
    await flush();
    await flush();
    assert.deepEqual(notification.calls.map(c => c.type), ['edcb.recordingFailed', 'edcb.recordingWarning']);
    assert.equal(notification.calls[0].payload.name, '番組6');
    assert.equal(notification.calls[0].payload.status, 'チューナー不足');
    // 続けて同じ結果を通知し直さない
    notify.waits[1](notifyInfo(3, 7));
    await flush();
    await flush();
    await flush();
    assert.equal(notification.calls.length, 2);
});

test('録画結果の通知: edcb.notifyRecResults が false なら通知しない', async () => {
    const notification = dispatcherStub();
    const notify = createNotifyClient();
    let list = [];
    const { model } = createModel({
        notify: true,
        notification,
        edcb: { url: 'http://127.0.0.1:5510', ctrlUrl: 'tcp://127.0.0.1:4510', notifyRecResults: false },
        client: { enumRecInfoBasic: async () => list, getNotifySrvInfo: notify.getNotifySrvInfo },
    });
    await model.getActivity();
    await flush();
    await flush();
    list = [recInfo(6, { startTime: NOW - 3600000, recStatus: 7 })];
    notify.waits[0](notifyInfo(3, 6));
    await flush();
    await flush();
    assert.deepEqual(notification.calls, []);
});

test('動作状況: 直近 24 時間の失敗・注意の件数と、新しい失敗・注意を返す', async () => {
    const list = [
        recInfo(1, { startTime: NOW - 3600000 }),
        recInfo(2, { startTime: NOW - 7200000, recStatus: 7 }),
        recInfo(3, { startTime: NOW - 10800000, recStatus: 11 }),
        recInfo(4, { startTime: NOW - 30 * 3600000, recStatus: 12 }), // 24 時間より前
    ];
    const { model } = createModel({ client: { enumRecInfoBasic: async () => list } });
    const { recent } = await model.getActivity();
    assert.equal(recent.errorCount, 1);
    assert.equal(recent.warnCount, 1);
    assert.deepEqual(recent.items.map(i => i.id), [2, 3]);

    // 録画結果が取れなくても動作状況は返す
    const broken = createModel({ client: { enumRecInfoBasic: async () => { throw new Error('boom'); } } });
    assert.equal((await broken.model.getActivity()).recent, null);
});

test('チューナーの時間割: 割り当てを時間順に並べ、範囲外と終了済みは除き、使用中・重なりを返す', async () => {
    const mk = (reserveId, startOffsetMin, durMin, extra = {}) => reserveData({ reserveId, startTime: NOW + startOffsetMin * 60000, durationSecond: durMin * 60, title: `予約${reserveId}`, ...extra });
    const reserves = [mk(1, 60, 30), mk(2, 10, 30), mk(3, 3000, 30) /* 50 時間後 */, mk(4, -120, 30) /* 終了済み */, mk(5, 120, 30, { overlapMode: 2 })];
    const { model } = createModel({
        client: {
            enumReserve: async () => reserves,
            enumTunerReserve: async () => [
                { tunerId: 1, tunerName: 'BonDriver_A.dll', reserveIds: [1, 2, 3, 4] },
                { tunerId: 2, tunerName: 'BonDriver_B.dll', reserveIds: [5] },
                { tunerId: 3, tunerName: 'BonDriver_C.dll', reserveIds: [] },
            ],
            enumTunerProcess: async () => [{ tunerId: 2, processId: 1, drop: 0n, scramble: 0n, signalLevel: 0, space: 0, ch: 0, onid: 0, tsid: 0, recFlag: true, epgCapFlag: false }],
        },
    });
    const timeline = await model.getTunerTimeline(24);
    assert.equal(timeline.hours, 24);
    assert.equal(timeline.tuners.length, 3);
    const t1 = timeline.tuners[0];
    assert.deepEqual(t1.reserves.map(r => r.reserveId), [2, 1]); // 開始が早い順。50 時間後と終了済みは除く
    assert.equal(t1.reserveCount, 4); // 総数は範囲外も含む
    assert.equal(t1.inUse, false);
    assert.equal(timeline.tuners[1].inUse, true);
    assert.equal(timeline.tuners[1].reserves[0].overlapMode, 2);
    assert.deepEqual(timeline.tuners[2].reserves, []);
    // 範囲は 1〜72 時間に収める
    assert.equal((await model.getTunerTimeline(0)).hours, 1);
    assert.equal((await model.getTunerTimeline(999)).hours, 72);
    // 50 時間後の予約は 72 時間なら入る
    assert.deepEqual((await model.getTunerTimeline(72)).tuners[0].reserves.map(r => r.reserveId), [2, 1, 3]);
});

// -----------------------------------------------------------------------------
// 自動予約・録画結果・EPG 取得の操作 (書き込み)
// -----------------------------------------------------------------------------

const autoAddData = (dataId, overrides = {}) => ({
    dataId,
    andKey: 'ニュース',
    notKey: '',
    keyDisabled: false,
    caseSensitive: false,
    regExp: false,
    titleOnly: false,
    serviceKeys: [],
    contentCount: 0,
    dateCount: 0,
    aimai: false,
    recSetting: baseRecSetting({ priority: 2, recMode: 1 }),
    addCount: 3,
    contents: [],
    dates: [],
    videoList: [],
    audioList: [],
    notContent: false,
    notDate: false,
    freeCa: 0,
    durationMin: 0,
    durationMax: 0,
    chkRecEnd: false,
    chkRecDay: 6,
    rawAndKey: 'ニュース',
    rawKeyRest: Buffer.from([1, 2, 3]),
    rawTrailingBytes: Buffer.from([9]),
    ...overrides,
});

test('自動予約の変更: 無効にするのは先頭の印を足すだけ、有効に戻すのは印を外すだけで、ほかの生の値は変えない', async () => {
    const original = autoAddData(1, { rawAndKey: 'C!{999}ニュース', andKey: 'ニュース', caseSensitive: true });
    const { model, client } = createModel({ client: { enumAutoAdd: async () => [original] } });
    await model.chgAutoAdd(1, { enabled: false });
    assert.equal(client.chgAutoAdd.calls.length, 1);
    const sent = client.chgAutoAdd.calls[0][0][0];
    assert.equal(sent.rawAndKey, '^!{999}C!{999}ニュース');
    assert.deepEqual(sent.rawKeyRest, original.rawKeyRest);
    assert.deepEqual(sent.rawTrailingBytes, original.rawTrailingBytes);
    assert.equal(sent.addCount, 3);
    assert.equal(original.rawAndKey, 'C!{999}ニュース'); // 渡された元の値を書き換えない

    const disabled = autoAddData(2, { keyDisabled: true, rawAndKey: '^!{999}ニュース' });
    const m2 = createModel({ client: { enumAutoAdd: async () => [disabled] } });
    await m2.model.chgAutoAdd(2, { enabled: true });
    assert.equal(m2.client.chgAutoAdd.calls[0][0][0].rawAndKey, 'ニュース');
});

test('自動予約の変更: 優先度だけ変える。すでに同じなら EDCB へ書かない。入力は検証する', async () => {
    const { model, client } = createModel({ client: { enumAutoAdd: async () => [autoAddData(1)] } });
    await model.chgAutoAdd(1, { priority: 4 });
    assert.equal(client.chgAutoAdd.calls[0][0][0].recSetting.priority, 4);
    assert.equal(client.chgAutoAdd.calls[0][0][0].rawAndKey, 'ニュース');

    await model.chgAutoAdd(1, { priority: 2, enabled: true }); // どちらも現状と同じ
    assert.equal(client.chgAutoAdd.calls.length, 1);

    await assert.rejects(() => model.chgAutoAdd(1, {}), err => err.message.startsWith('EdcbControlBadRequest'));
    await assert.rejects(() => model.chgAutoAdd(1, { priority: 9 }), err => err.message.startsWith('EdcbControlBadRequest'));
    await assert.rejects(() => model.chgAutoAdd(1, { enabled: 'yes' }), err => err.message.startsWith('EdcbControlBadRequest'));
    await assert.rejects(() => model.chgAutoAdd(99, { enabled: false }), err => err.message.startsWith('EdcbControlNotFound'));
});

test('自動予約の削除: 存在を確かめてから削除し、無ければ 404。成功・失敗をログに残す', async () => {
    const { model, client, logs } = createModel({ client: { enumAutoAdd: async () => [autoAddData(5)] } });
    await model.delAutoAdd(5);
    assert.deepEqual(client.delAutoAdd.calls[0][0], [5]);
    await assert.rejects(() => model.delAutoAdd(6), err => err.message.startsWith('EdcbControlNotFound'));
    assert.equal(client.delAutoAdd.calls.length, 1);
    assert.ok(logs.info.some(m => m.includes('autoadd deleted: id=5')));
    assert.ok(logs.error.some(m => m.includes('autoadd deleted: id=6 failed')));
});

test('録画結果の保護: 取得した情報の protect だけを変えて書き、同じ状態なら書かない。無ければ 404', async () => {
    const info = recInfo(7, { protectFlag: false });
    const { model, client } = createModel({ client: { getRecInfo: async () => info } });
    await model.chgRecResult(7, { protect: true });
    assert.equal(client.chgProtectRecInfo.calls.length, 1);
    assert.equal(client.chgProtectRecInfo.calls[0][0][0].protectFlag, true);
    assert.equal(client.chgProtectRecInfo.calls[0][0][0].id, 7);
    await model.chgRecResult(7, { protect: false }); // すでに同じ
    assert.equal(client.chgProtectRecInfo.calls.length, 1);
    await assert.rejects(() => model.chgRecResult(7, {}), err => err.message.startsWith('EdcbControlBadRequest'));

    const missing = createModel();
    await assert.rejects(() => missing.model.chgRecResult(7, { protect: true }), err => err.message.startsWith('EdcbControlNotFound'));
    assert.equal(missing.client.chgProtectRecInfo.calls.length, 0);
});

test('録画結果の削除: 保護中は 409 で削除しない。無ければ 404。録画ファイルには触れない (一覧から外すだけ)', async () => {
    const { model, client } = createModel({ client: { getRecInfo: async id => recInfo(id, { protectFlag: id === 8 }) } });
    await model.delRecResult(7);
    assert.deepEqual(client.delRecInfo.calls[0][0], [7]);
    await assert.rejects(() => model.delRecResult(8), err => err.message.startsWith('EdcbControlConflict'));
    assert.equal(client.delRecInfo.calls.length, 1);
    const missing = createModel();
    await assert.rejects(() => missing.model.delRecResult(1), err => err.message.startsWith('EdcbControlNotFound'));
    await assert.rejects(() => missing.model.delRecResult(-1), err => err.message.startsWith('EdcbControlBadRequest'));
});

test('EPG 取得の要求: EDCB に要求を送る。書き込みのあとは録画結果・自動予約のキャッシュを破棄する', async () => {
    let list = [recInfo(1)];
    const { model, client } = createModel({ client: { enumRecInfoBasic: async () => list, getRecInfo: async () => recInfo(1) } });
    await model.epgCapNow();
    assert.equal(client.epgCapNow.calls.length, 1);

    await model.getRecResults();
    list = [recInfo(1), recInfo(2)];
    assert.equal((await model.getRecResults()).allCount, 1); // キャッシュ
    await model.delRecResult(1); // 書き込みで破棄
    assert.equal((await model.getRecResults()).allCount, 2);
});

test('自動予約・録画結果・EPG 取得の書き込み: 未許可では EDCB へ一切接続しない', async () => {
    const denied = createModel({ edcb: { url: 'http://127.0.0.1:5510', ctrlUrl: 'tcp://127.0.0.1:4510', allowControl: false } });
    for (const call of [
        () => denied.model.chgAutoAdd(1, { enabled: false }),
        () => denied.model.delAutoAdd(1),
        () => denied.model.chgRecResult(1, { protect: true }),
        () => denied.model.delRecResult(1),
        () => denied.model.epgCapNow(),
    ]) {
        await assert.rejects(call, err => err.message === 'EdcbControlNotAllowed');
    }
    assert.equal(denied.deps.clientProvider.create.calls.length, 0);
});

// -----------------------------------------------------------------------------
// 予約の詳細設定の編集 (録画モード・連続録画・部分受信・チューナー固定・録画後の動作)
// -----------------------------------------------------------------------------

test('詳細設定: 指定した項目だけが変わり、ほかのフィールド (録画フォルダ・バッチ・生の値) は元のまま', async () => {
    const original = reserveData({ recSetting: baseRecSetting({ recMode: 1, batFilePath: 'C:\\bat\\post.bat', recFolderList: [{ recFolder: 'F:\\x', writePlugIn: 'Write_Default.dll', recNamePlugIn: '', rawUnusedString: '', rawTrailingBytes: Buffer.alloc(0) }] }) });
    const { model, client } = createModel({
        client: { enumReserve: async () => [original], enumTunerReserve: async () => [{ tunerId: 0x10001, tunerName: 'BonDriver_A.dll', reserveIds: [] }] },
    });
    await model.chgReserve(100, { recMode: 3, continueRec: true, partialRec: true, tunerId: 0x10001, suspendMode: 2, reboot: true });
    const sent = client.chgReserve.calls[0][0][0];
    assert.deepEqual(diffReserve(original, sent), [
        'recSetting.recMode', 'recSetting.suspendMode', 'recSetting.rebootFlag', 'recSetting.continueRecFlag', 'recSetting.partialRecFlag', 'recSetting.tunerId',
    ].sort((a, b) => diffOrder(a) - diffOrder(b)));
    assert.equal(sent.recSetting.recMode, 3);
    assert.equal(sent.recSetting.continueRecFlag, true);
    assert.equal(sent.recSetting.partialRecFlag, 1);
    assert.equal(sent.recSetting.tunerId, 0x10001);
    assert.equal(sent.recSetting.suspendMode, 2);
    assert.equal(sent.recSetting.rebootFlag, true);
    // バッチ・録画フォルダは変更項目に無いので一切変わらない
    assert.equal(sent.recSetting.batFilePath, 'C:\\bat\\post.bat');
    assert.equal(sent.recSetting.recFolderList[0].recFolder, 'F:\\x');
});

function diffOrder(path) {
    return ['recSetting.recMode', 'recSetting.suspendMode', 'recSetting.rebootFlag', 'recSetting.continueRecFlag', 'recSetting.partialRecFlag', 'recSetting.tunerId'].indexOf(path);
}

test('詳細設定: 録画モードを変えても有効・無効の状態は保つ (無効な予約は無効側の対応する値にする)', async () => {
    const disabled = reserveData({ recSetting: baseRecSetting({ recMode: 5 }) }); // 指定サービスの無効
    const { model, client } = createModel({ client: { enumReserve: async () => [disabled] } });
    await model.chgReserve(100, { recMode: 0 });
    assert.equal(client.chgReserve.calls[0][0][0].recSetting.recMode, 9); // 全サービスの無効

    const enabled = createModel({ client: { enumReserve: async () => [reserveData({ recSetting: baseRecSetting({ recMode: 1 }) })] } });
    await enabled.model.chgReserve(100, { recMode: 4 });
    assert.equal(enabled.client.chgReserve.calls[0][0][0].recSetting.recMode, 4);

    // 有効化と録画モードを同時に指定しても、有効になったうえで指定のモード
    const both = createModel({ client: { enumReserve: async () => [reserveData({ recSetting: baseRecSetting({ recMode: 5 }) })] } });
    await both.model.chgReserve(100, { enabled: true, recMode: 2 });
    assert.equal(both.client.chgReserve.calls[0][0][0].recSetting.recMode, 2);
});

test('詳細設定: 値の検証。範囲外・型違い・EDCB に無いチューナーは 400 で、何も書かない', async () => {
    const { model, client } = createModel({
        client: { enumReserve: async () => [reserveData()], enumTunerReserve: async () => [{ tunerId: 7, tunerName: 'x', reserveIds: [] }] },
    });
    for (const bad of [{ recMode: 5 }, { recMode: -1 }, { recMode: 1.5 }, { suspendMode: 9 }, { continueRec: 'yes' }, { partialRec: 1 }, { reboot: 'x' }, { tunerId: -1 }, { tunerId: 999 }]) {
        await assert.rejects(() => model.chgReserve(100, bad), err => err.message.startsWith('EdcbControlBadRequest'), JSON.stringify(bad));
    }
    assert.equal(client.chgReserve.calls.length, 0);
    // 0 (自動) と既知のチューナーは通る
    await model.chgReserve(100, { tunerId: 0 });
    await model.chgReserve(100, { tunerId: 7 });
    assert.equal(client.chgReserve.calls.length, 2);
});

test('一覧: 録画モードは有効・無効に関わらず元のモード、詳細設定の項目も返す', async () => {
    const { model } = createModel({
        client: {
            enumReserve: async () => [
                reserveData({ reserveId: 1, recSetting: baseRecSetting({ recMode: 7, continueRecFlag: true, partialRecFlag: 1, tunerId: 5, suspendMode: 3, rebootFlag: true }) }),
                reserveData({ reserveId: 2, recSetting: baseRecSetting({ recMode: 2 }) }),
            ],
        },
    });
    const { reserves } = await model.getReserves();
    assert.deepEqual(
        { enabled: reserves[0].enabled, recMode: reserves[0].recMode, continueRec: reserves[0].continueRec, partialRec: reserves[0].partialRec, tunerId: reserves[0].tunerId, suspendMode: reserves[0].suspendMode, reboot: reserves[0].reboot },
        { enabled: false, recMode: 3, continueRec: true, partialRec: true, tunerId: 5, suspendMode: 3, reboot: true },
    );
    assert.equal(reserves[1].recMode, 2);
    assert.equal(reserves[1].partialRec, false);
});

// -----------------------------------------------------------------------------
// ルールからの自動予約の追加 (EDCB のサービス一覧・自動予約の変換用の形・新規追加)
// -----------------------------------------------------------------------------

const convKey = (overrides = {}) => ({
    andKey: '新番組',
    notKey: '',
    keyDisabled: false,
    caseSensitive: false,
    regExp: false,
    titleOnly: true,
    contents: [{ contentNibble: 0x0602, userNibble: 0xffff }],
    dates: [{ startDayOfWeek: 1, startHour: 18, startMin: 0, endDayOfWeek: 2, endHour: 6, endMin: 0 }],
    serviceKeys: [(32391n << 32n) | (7n << 16n) | 23608n],
    aimai: false,
    notContent: false,
    notDate: false,
    freeCa: 0,
    durationMin: 0,
    durationMax: 0,
    chkRecEnd: false,
    chkRecDay: 6,
    ...overrides,
});

test('自動予約の追加: 変換した検索条件から作り、増えた自動予約の ID を返す。生の値は組み立て関数で作る', async () => {
    let list = [autoAddData(1)];
    const { model, client } = createModel({
        client: {
            enumAutoAdd: async () => list,
            addAutoAdd: async ([data]) => {
                list = [...list, { ...autoAddData(77), rawAndKey: data.rawAndKey }];
            },
        },
    });
    const id = await model.addAutoAdd({ key: convKey({ keyDisabled: true, caseSensitive: true, durationMin: 15 }), priority: 3, startMarginSec: 10, endMarginSec: 20 });
    assert.equal(id, 77);
    const sent = client.addAutoAdd.calls[0][0][0];
    assert.equal(sent.dataId, 0);
    assert.equal(sent.rawAndKey, '^!{999}C!{999}D!{100150000}新番組');
    assert.ok(Buffer.isBuffer(sent.rawKeyRest) && sent.rawKeyRest.length > 0);
    assert.deepEqual({ p: sent.recSetting.priority, m: sent.recSetting.useMarginFlag, s: sent.recSetting.startMargin, e: sent.recSetting.endMargin, mode: sent.recSetting.recMode }, { p: 3, m: true, s: 10, e: 20, mode: 1 });
    // マージンが片方なら既定に従う
    const noMargin = createModel({ client: { enumAutoAdd: async () => [], addAutoAdd: async () => undefined } });
    await noMargin.model.addAutoAdd({ key: convKey(), priority: 2, startMarginSec: null, endMarginSec: null });
    assert.equal(noMargin.client.addAutoAdd.calls[0][0][0].recSetting.useMarginFlag, false);
});

test('自動予約の追加: 同じ検索条件がすでにあれば 409。条件が空・優先度が範囲外は 400。追加は書き込みなので許可がなければ接続しない', async () => {
    const existing = autoAddData(5, { rawAndKey: '新番組', notKey: '', regExp: false, titleOnly: true, serviceKeys: [(32391n << 32n) | (7n << 16n) | 23608n] });
    const { model, client } = createModel({ client: { enumAutoAdd: async () => [existing] } });
    await assert.rejects(() => model.addAutoAdd({ key: convKey(), priority: 2, startMarginSec: null, endMarginSec: null }), err => err.message.startsWith('EdcbControlConflict'));
    await assert.rejects(() => model.addAutoAdd({ key: convKey({ andKey: '', contents: [], serviceKeys: [] }), priority: 2, startMarginSec: null, endMarginSec: null }), err => err.message.startsWith('EdcbControlBadRequest'));
    await assert.rejects(() => model.addAutoAdd({ key: convKey({ andKey: '別' }), priority: 9, startMarginSec: null, endMarginSec: null }), err => err.message.startsWith('EdcbControlBadRequest'));
    assert.equal(client.addAutoAdd.calls.length, 0);

    const denied = createModel({ edcb: { url: 'http://127.0.0.1:5510', ctrlUrl: 'tcp://127.0.0.1:4510', allowControl: false } });
    await assert.rejects(() => denied.model.addAutoAdd({ key: convKey(), priority: 2, startMarginSec: null, endMarginSec: null }), err => err.message === 'EdcbControlNotAllowed');
    await assert.rejects(() => denied.model.getServiceList(), err => err.message === 'EdcbControlNotAllowed');
    await assert.rejects(() => denied.model.getAutoAddKey(1), err => err.message === 'EdcbControlNotAllowed');
    assert.equal(denied.deps.clientProvider.create.calls.length, 0);
});

test('サービス一覧と自動予約の変換用の形: サービスは onid/tsid/sid だけ、自動予約は検索条件と録画設定を返す。無ければ 404', async () => {
    const { model } = createModel({
        client: {
            enumAutoAdd: async () => [autoAddData(3, { keyDisabled: true, recSetting: baseRecSetting({ priority: 4, recMode: 6, useMarginFlag: true, startMargin: 5, endMargin: 6 }) })],
        },
    });
    assert.deepEqual(await model.getServiceList(), [{ onid: 32391, tsid: 7, sid: 23608 }]);
    const item = await model.getAutoAddKey(3);
    assert.equal(item.key.andKey, 'ニュース');
    assert.equal(item.key.keyDisabled, true);
    assert.equal(item.priority, 4);
    assert.equal(item.recEnabled, false); // recMode 6 は無効
    assert.deepEqual([item.startMarginSec, item.endMarginSec], [5, 6]);
    await assert.rejects(() => model.getAutoAddKey(9), err => err.message.startsWith('EdcbControlNotFound'));
});

// -----------------------------------------------------------------------------
// 番組表の差の検証 (EDCB と EPGStation の番組表を局ごとに突き合わせる)
// -----------------------------------------------------------------------------

test('番組表の差: イベント ID と開始時刻 (差 5 分以内) で突き合わせ、片方にしかない番組を返す', async () => {
    const t0 = Date.now() + 10 * 60000;
    const edcbEvents = [
        { ...EVENT, eid: 1, hasStartTime: true, startTime: t0, shortEventName: '両方にある' },
        { ...EVENT, eid: 2, hasStartTime: true, startTime: t0 + 3600000, shortEventName: 'EDCB だけ' },
        { ...EVENT, eid: 3, hasStartTime: true, startTime: t0 + 7200000, shortEventName: '開始時刻が 10 分ずれる' },
        { ...EVENT, eid: 4, hasStartTime: false, startTime: 0, shortEventName: '開始時刻なし (数えない)' },
    ];
    const programs = [
        { id: 11, eventId: 1, startAt: t0 + 60000, name: '両方にある' }, // 1 分のずれは同じ番組
        { id: 12, eventId: 5, startAt: t0 + 5400000, name: 'EPGStation だけ' },
        { id: 13, eventId: 3, startAt: t0 + 7200000 + 600000, name: '開始時刻が 10 分ずれる' },
    ];
    const { model, client } = createModel({
        client: { enumPgInfoEx: async () => [{ serviceInfo: SERVICE, eventList: edcbEvents }] },
        findSchedule: async () => programs,
    });
    const diff = await model.getEpgDiff({ hours: 6 });
    assert.equal(diff.hours, 6);
    assert.equal(diff.checkedChannels, 1);
    assert.equal(diff.skippedChannels, 0);
    const svc = diff.services[0];
    assert.equal(svc.channelId, CHANNEL.id);
    assert.equal(svc.edcbCount, 3); // 開始時刻なしは数えない
    assert.equal(svc.epgstationCount, 3);
    assert.deepEqual(svc.onlyEdcb.map(e => e.eventId), [2, 3]);
    assert.deepEqual(svc.onlyEpgstation.map(e => e.eventId), [5, 3]);
    assert.equal(svc.onlyEdcbCount, 2);
    assert.equal(svc.onlyEpgstationCount, 2);
    assert.equal(svc.onlyEdcb[0].title, 'EDCB だけ');
    // 局の問い合わせは 1 回 (サービス 1 つぶん)
    assert.equal(client.enumPgInfoEx.calls.length, 1);
    assert.equal(client.enumPgInfoEx.calls[0][0].length, 4);
});

test('番組表の差: 範囲は 1〜12 時間に収める。EDCB に対応するサービスのない局は比べずに数だけ返す。局を指定できる', async () => {
    const other = { id: 2, networkId: 1, serviceId: 999, name: '無い局', halfWidthName: '無い局' };
    const { model } = createModel({ channelFindAll: async () => [CHANNEL, other], client: { enumPgInfoEx: async () => [{ serviceInfo: SERVICE, eventList: [] }] } });
    const diff = await model.getEpgDiff({ hours: 99 });
    assert.equal(diff.hours, 12);
    assert.equal(diff.checkedChannels, 1);
    assert.equal(diff.skippedChannels, 1);
    assert.equal((await model.getEpgDiff({ hours: 0 })).hours, 1);
    const one = await model.getEpgDiff({ channelId: other.id });
    assert.equal(one.checkedChannels, 0);
    assert.equal(one.skippedChannels, 1);
});

test('番組表の差: 局が多くても EDCB への問い合わせは 10 局ずつ、比べる局は最大 40 局。未許可は接続しない', async () => {
    const many = Array.from({ length: 55 }, (_, i) => ({ id: 1000 + i, networkId: 32391, serviceId: 20000 + i, name: `局${i}`, halfWidthName: `局${i}` }));
    const services = many.map(c => ({ ...SERVICE, sid: c.serviceId, serviceName: c.name }));
    const { model, client } = createModel({ channelFindAll: async () => many, client: { enumService: async () => services, enumPgInfoEx: async () => [] } });
    const diff = await model.getEpgDiff();
    assert.equal(diff.checkedChannels, 40);
    assert.equal(client.enumPgInfoEx.calls.length, 4); // 10 局ずつ 4 回
    assert.ok(client.enumPgInfoEx.calls.every(call => call[0].length === 40));

    const denied = createModel({ edcb: { url: 'http://127.0.0.1:5510', ctrlUrl: 'tcp://127.0.0.1:4510', allowControl: false } });
    await assert.rejects(() => denied.model.getEpgDiff(), err => err.message === 'EdcbControlNotAllowed');
    assert.equal(denied.deps.clientProvider.create.calls.length, 0);
});

// -----------------------------------------------------------------------------
// 自動予約の検索条件の編集 (キーワード・除外・フラグ・局・ジャンル。ほかの条件は読んだ値のまま)
// -----------------------------------------------------------------------------

const { buildAutoAddKeyRest, buildAutoAddRawAndKey } = require('../../dist/model/api/edcb/ctrlcmd/CtrlCmdStructs');

const specOf = (item, overrides = {}) => ({
    andKey: item.andKey, notKey: item.notKey, keyDisabled: item.keyDisabled, caseSensitive: item.caseSensitive, regExp: item.regExp, titleOnly: item.titleOnly,
    contents: item.contents, dates: item.dates, serviceKeys: item.serviceKeys, aimai: item.aimai, notContent: item.notContent, notDate: item.notDate,
    freeCa: item.freeCa, durationMin: item.durationMin, durationMax: item.durationMax, chkRecEnd: item.chkRecEnd, chkRecDay: item.chkRecDay,
    videoList: item.videoList, audioList: item.audioList, ...overrides,
});

const editable = (overrides = {}) => {
    const base = autoAddData(1, {
        notKey: '再',
        regExp: true,
        titleOnly: true,
        contents: [{ contentNibble: 0x0602, userNibble: 0xffff }],
        dates: [{ startDayOfWeek: 1, startHour: 18, startMin: 0, endDayOfWeek: 2, endHour: 6, endMin: 0 }],
        serviceKeys: [(32391n << 32n) | (7n << 16n) | 23608n],
        durationMin: 15,
        videoList: [3],
        rawAndKey: 'D!{100150000}ニュース',
        ...overrides,
    });
    base.rawAndKey = buildAutoAddRawAndKey(specOf(base));
    base.rawKeyRest = buildAutoAddKeyRest(specOf(base));

    return base;
};

test('検索条件の編集: キーワード・除外・フラグを差し替え、日時・長さ・映像などは読んだ値のまま書き戻す', async () => {
    const item = editable();
    const { model, client } = createModel({ client: { enumAutoAdd: async () => [item] } });
    await model.chgAutoAdd(1, { keyword: '新番組', notKeyword: '再|特番', regExp: false, titleOnly: false, caseSensitive: true, aimai: true });
    const sent = client.chgAutoAdd.calls[0][0][0];
    const expected = specOf(item, { andKey: '新番組', notKey: '再|特番', regExp: false, titleOnly: false, caseSensitive: true, aimai: true });
    assert.equal(sent.rawAndKey, buildAutoAddRawAndKey(expected));
    assert.equal(sent.rawAndKey, 'C!{999}D!{100150000}新番組'); // 番組の長さの印は保たれる
    assert.deepEqual(sent.rawKeyRest, buildAutoAddKeyRest(expected));
    // 録画設定・予約件数・末尾は変わらない
    assert.deepEqual(sent.recSetting, item.recSetting);
    assert.equal(sent.addCount, item.addCount);
});

test('検索条件の編集: 局は EPGStation の局 ID から EDCB のサービスへ、ジャンルは ARIB の値へ。有効・無効も同時に変えられる', async () => {
    const item = editable();
    const { model, client } = createModel({ client: { enumAutoAdd: async () => [item] } });
    await model.chgAutoAdd(1, { channelIds: [CHANNEL.id], genres: [{ genre: 7 }, { genre: 6, subGenre: 3 }], enabled: false });
    const sent = client.chgAutoAdd.calls[0][0][0];
    const expected = specOf(item, {
        serviceKeys: [(32391n << 32n) | (7n << 16n) | 23608n],
        contents: [{ contentNibble: 0x07ff, userNibble: 0xffff }, { contentNibble: 0x0603, userNibble: 0xffff }],
        keyDisabled: true,
    });
    assert.deepEqual(sent.rawKeyRest, buildAutoAddKeyRest(expected));
    assert.ok(sent.rawAndKey.startsWith('^!{999}'));

    // 空配列は「全局」「ジャンルなし」
    const cleared = createModel({ client: { enumAutoAdd: async () => [item] } });
    await cleared.model.chgAutoAdd(1, { channelIds: [], genres: [] });
    const c = cleared.client.chgAutoAdd.calls[0][0][0];
    assert.deepEqual(c.rawKeyRest, buildAutoAddKeyRest(specOf(item, { serviceKeys: [], contents: [] })));
});

test('検索条件の編集: 変更がなければ書かない。局が EPGStation・EDCB に無い・条件が空・長すぎる入力は 400', async () => {
    const item = editable();
    const { model, client } = createModel({ client: { enumAutoAdd: async () => [item] } });
    await model.chgAutoAdd(1, { keyword: item.andKey, notKeyword: item.notKey, regExp: true });
    assert.equal(client.chgAutoAdd.calls.length, 0);

    for (const bad of [
        { channelIds: [999999] },
        { keyword: 'x'.repeat(1001) },
        { notKeyword: 1 },
        { genres: [{ genre: 99 }] },
        { genres: 'x' },
        { channelIds: 'x' },
        { regExp: 'yes' },
        { keyword: '', channelIds: [], genres: [] },
    ]) {
        await assert.rejects(() => model.chgAutoAdd(1, bad), err => err.message.startsWith('EdcbControlBadRequest'), JSON.stringify(bad));
    }
    assert.equal(client.chgAutoAdd.calls.length, 0);
    // 空の指定は何も変更しない扱いで 400
    await assert.rejects(() => model.chgAutoAdd(1, {}), err => err.message.startsWith('EdcbControlBadRequest'));
});

test('自動予約の一覧: EPGStation の局とジャンル・時間帯・長さを、編集フォームに渡せる形で返す', async () => {
    const item = editable({ serviceKeys: [(32391n << 32n) | (7n << 16n) | 23608n, (1n << 32n) | 99n], notContent: true });
    const { model } = createModel({ client: { enumAutoAdd: async () => [item] } });
    const { autoAdds } = await model.getAutoAdds();
    const a = autoAdds[0];
    assert.deepEqual(a.channelIds, [CHANNEL.id]);
    assert.equal(a.unmappedServiceCount, 1); // EPGStation に無い局
    assert.deepEqual(a.genres, [{ genre: 6, subGenre: 2 }]);
    assert.equal(a.notContent, true);
    assert.deepEqual(a.times, [{ start: 18, range: 12, week: 0b0000010 }]);
    assert.equal(a.timesComplex, false);
    assert.equal(a.durationMinSec, 900);
    assert.equal(a.durationMaxSec, 0);
});

// -----------------------------------------------------------------------------
// 自動予約の条件で選ばれる番組 (EDCB 自身の番組検索。保存前の編集を重ねられる。読み取り専用)
// -----------------------------------------------------------------------------

test('選ばれる番組: 自動予約の条件に編集を重ねて EDCB の番組検索を呼び、これから放送される番組を開始が早い順に返す', async () => {
    const item = editable();
    const t = Date.now();
    const ev = (eid, startOffsetMin, name, extra = {}) => ({ onid: 32391, tsid: 7, sid: 23608, eid, hasStartTime: true, startTime: t + startOffsetMin * 60000, hasDuration: true, durationSec: 1800, shortEventName: name, ...extra });
    const { model, client } = createModel({
        client: {
            enumAutoAdd: async () => [item],
            searchPg: async () => [ev(3, 120, '三番目'), ev(1, 10, '一番目'), ev(2, 60, '二番目'), ev(9, -120, '終わった番組'), ev(8, 5, '放送中', { startTime: t - 600000 }), ev(7, 1, '開始時刻なし', { hasStartTime: false })],
        },
    });
    const result = await model.searchAutoAddPrograms({ id: 1, keyword: '編集中のキーワード', channelIds: [CHANNEL.id] });
    assert.equal(result.total, 4); // 終わった番組・開始時刻なしは除く。放送中は含む
    assert.deepEqual(result.items.map(i => i.eventId), [8, 1, 2, 3]);
    assert.equal(result.items[1].title, '一番目');
    assert.equal(result.items[1].endAt - result.items[1].startAt, 1800000);
    assert.equal(result.items[1].stationName, 'EDCB CH');
    assert.equal(result.items[1].channelId, CHANNEL.id);
    // 検索に渡した条件: 編集を重ね、無効の印は付けない。元の自動予約は書き換えない
    const spec = client.searchPg.calls[0][0];
    assert.equal(spec.andKey, '編集中のキーワード');
    assert.equal(spec.keyDisabled, false);
    assert.deepEqual(spec.dates, item.dates);
    assert.equal(client.chgAutoAdd.calls.length + client.addAutoAdd.calls.length, 0);
    assert.equal(item.andKey, 'ニュース');
});

test('選ばれる番組: 件数が多いときは先頭 50 件と総数。無効な自動予約も調べられる。無ければ 404、入力不正は 400、未許可は接続しない', async () => {
    const t = Date.now();
    const many = Array.from({ length: 80 }, (_, i) => ({ onid: 32391, tsid: 7, sid: 23608, eid: i, hasStartTime: true, startTime: t + (i + 1) * 60000, hasDuration: true, durationSec: 600, shortEventName: `番組${i}` }));
    const disabled = editable({ keyDisabled: true });
    const { model } = createModel({ client: { enumAutoAdd: async () => [disabled], searchPg: async () => many } });
    const r = await model.searchAutoAddPrograms({ id: 1 });
    assert.equal(r.total, 80);
    assert.equal(r.items.length, 50);
    assert.equal(r.items[0].eventId, 0);

    await assert.rejects(() => model.searchAutoAddPrograms({ id: 99 }), err => err.message.startsWith('EdcbControlNotFound'));
    await assert.rejects(() => model.searchAutoAddPrograms({ id: -1 }), err => err.message.startsWith('EdcbControlBadRequest'));
    await assert.rejects(() => model.searchAutoAddPrograms({ id: 1, keyword: 'x'.repeat(1001) }), err => err.message.startsWith('EdcbControlBadRequest'));
    await assert.rejects(() => model.searchAutoAddPrograms({ id: 1, channelIds: [999999] }), err => err.message.startsWith('EdcbControlBadRequest'));

    const denied = createModel({ edcb: { url: 'http://127.0.0.1:5510', ctrlUrl: 'tcp://127.0.0.1:4510', allowControl: false } });
    await assert.rejects(() => denied.model.searchAutoAddPrograms({ id: 1 }), err => err.message === 'EdcbControlNotAllowed');
    assert.equal(denied.deps.clientProvider.create.calls.length, 0);
});

test('字幕・データ放送を更新し未知ビットとバッチ・フォルダ設定を保持する',async()=>{
    let current=reserveData({recSetting:baseRecSetting({serviceMode:0x80000040,batFilePath:'unchanged.bat',rawTrailingBytes:Buffer.from([42])})});
    const {model,client}=createModel({client:{enumReserve:async()=>[current],chgReserve:async items=>{current=items[0];}}});
    const original=(await model.getReserves()).reserves[0];
    assert.equal(original.serviceDataMode,'default');
    assert.match(original.revision,/^[a-f0-9]{64}$/);
    await model.chgReserve(100,{expectedRevision:original.revision,serviceDataMode:'both'});
    assert.equal(current.recSetting.serviceMode,0x80000071);
    assert.equal(current.recSetting.batFilePath,'unchanged.bat');
    assert.deepEqual(current.recSetting.rawTrailingBytes,Buffer.from([42]));
    const updated=(await model.getReserves()).reserves[0];
    assert.equal(updated.serviceDataMode,'both');
    assert.notEqual(updated.revision,original.revision);
    await model.chgReserve(100,{expectedRevision:updated.revision,serviceDataMode:'default'});
    assert.equal(current.recSetting.serviceMode,0x80000070);
    assert.equal(client.chgReserve.calls.length,2);
});
test('古いrevisionと直前の他クライアント変更を拒否する',async()=>{
    let current=reserveData(), reads=0, changeOn=-1;
    const {model,client}=createModel({client:{enumReserve:async()=>{
        reads++;if(reads===changeOn)current={...current,recSetting:{...current.recSetting,priority:5}};
        return [current];
    }}});
    const original=(await model.getReserves()).reserves[0];
    current={...current,recSetting:{...current.recSetting,priority:4}};
    await assert.rejects(model.chgReserve(100,{expectedRevision:original.revision,priority:3}),/EdcbControlConflict/);
    const latest=(await model.getReserves()).reserves[0];
    changeOn=reads+2;
    await assert.rejects(model.chgReserve(100,{expectedRevision:latest.revision,priority:3}),/changed before write/);
    assert.equal(client.chgReserve.calls.length,0);
});
test('通信エラー後は再取得で変更を確認し、再送しない',async()=>{
    let current=reserveData();
    const {model,client}=createModel({client:{enumReserve:async()=>[current],chgReserve:async items=>{current=items[0];throw Error('timeout');}}});
    const item=(await model.getReserves()).reserves[0];
    await model.chgReserve(100,{expectedRevision:item.revision,priority:5});
    assert.equal(current.recSetting.priority,5);
    assert.equal(client.chgReserve.calls.length,1);
});
test('反映が確認できない場合は成功扱いせず、同じ書込みを再送しない',async()=>{
    for(const fail of [false,true]){
        const {model,client}=createModel({client:{enumReserve:async()=>[reserveData()],chgReserve:async()=>{if(fail)throw Error('timeout');}}});
        const item=(await model.getReserves()).reserves[0];
        await assert.rejects(model.chgReserve(100,{expectedRevision:item.revision,priority:5}),/not confirmed/);
        assert.equal(client.chgReserve.calls.length,1);
    }
});
test('字幕・データ放送の不正値やrevisionなしの更新を拒否する',async()=>{
    const {model,client}=createModel();
    for(const option of [{serviceDataMode:'both'},{serviceDataMode:'unknown',expectedRevision:'a'.repeat(64)},{expectedRevision:'invalid'}])
        await assert.rejects(model.chgReserve(100,option),/EdcbControlBadRequest/);
    assert.equal(client.chgReserve.calls.length,0);
});

test('new reservation supports validated REC_SETTING_DATA options without a second write', async () => {
    const { model, client } = createModel({ client: { enumReserve: async () => [], enumTunerReserve: async () => [{tunerId:123}] } });
    await model.addReserve({programId:PROGRAM.id,recMode:0,serviceDataMode:'both',continueRec:true,partialRec:true,tunerId:123});
    const sent=client.addReserve.calls[0][0][0].recSetting;
    assert.equal(sent.recMode,0);
    assert.equal(sent.serviceMode,0x31);
    assert.equal(sent.continueRecFlag,true);
    assert.equal(sent.partialRecFlag,1);
    assert.equal(sent.tunerId,123);
    await assert.rejects(model.addReserve({programId:PROGRAM.id,tunerId:456}),/EdcbControlBadRequest/);
    await assert.rejects(model.addReserve({programId:PROGRAM.id,serviceDataMode:'invalid'}),/EdcbControlBadRequest/);
    assert.equal(client.addReserve.calls.length,1);
});
