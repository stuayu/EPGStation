'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');

const {
    CtrlCmdReader,
    CtrlCmdWriter,
    CtrlCmdCodecError,
    edcbUnixMsToSystemTime,
    edcbSystemTimeToUnixMs,
    EDCB_JST_OFFSET_MS,
} = require('../../dist/model/api/edcb/ctrlcmd/CtrlCmdCodec');
const {
    readReserveData,
    writeReserveData,
    readServiceInfo,
    readServiceEventInfo,
    readEventInfo,
    writeRecSettingData,
} = require('../../dist/model/api/edcb/ctrlcmd/CtrlCmdStructs');
const {
    CtrlCmdClient,
    CtrlCmdError,
    parseCtrlUrl,
    EDCB_CTRL_CMD_VER,
    EDCB_CTRL_CMD_DEFAULT_PORT,
    EDCB_CTRL_CMD_MAX_RESPONSE_BYTES,
} = require('../../dist/model/api/edcb/ctrlcmd/CtrlCmdClient');

// Python 参照実装 (ref/CtrlCmdUtil.py の _CtrlCmdUtil__writeReserveData) で生成した
// 期待バイト列のフィクスチャ。生成スクリプトはリポジトリ外の
// EPGStation-edcb-notes/gen-ctrlcmd-fixtures.py にある。
const FIXTURE = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'fixtures', 'edcb-ctrlcmd-reserve.json'), 'utf-8'),
);

// --- テストヘルパー ---

// 既知の時刻 (JST)。Date.parse はオフセット込み ISO 文字列を正しく解釈する
const T2026 = Date.parse('2026-05-01T20:00:00+09:00');

// CtrlCmdWriter で期待リクエストを独立に組み立てる (本物の buildRequest とは別実装)
function expectedRequest(cmd, versioned, writePayload) {
    const w = new CtrlCmdWriter();
    w.writeInt(cmd);
    w.writeInt(0); // サイズ前置プレースホルダ
    if (versioned) {
        w.writeUshort(EDCB_CTRL_CMD_VER);
    }
    if (writePayload !== undefined) {
        writePayload(w);
    }
    const buf = w.toBuffer();
    buf.writeIntLE(buf.length - 8, 4, 4);
    return buf;
}

// ret + size + 本文の応答フレームを組み立てる
function frameResponse(ret, body) {
    const head = Buffer.alloc(8);
    head.writeIntLE(ret, 0, 4);
    head.writeIntLE(body.length, 4, 4);
    return Buffer.concat([head, body]);
}

// 127.0.0.1 の偽 TCP サーバを起動する。onRequest(request, socket) を呼ぶ
function startCtrlServer(onRequest) {
    const server = net.createServer((socket) => {
        const chunks = [];
        let total = null;
        socket.on('data', (d) => {
            chunks.push(d);
            const buf = Buffer.concat(chunks);
            if (total === null) {
                if (buf.length < 8) {
                    return;
                }
                total = 8 + buf.readIntLE(4, 4);
            }
            if (buf.length >= total) {
                socket.removeAllListeners('data');
                onRequest(buf, socket);
            }
        });
        socket.on('error', () => {});
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve(server));
    });
}

function portOf(server) {
    return server.address().port;
}

// --- コーデックプリミティブ: 手組バイト列 Comparison ---

test('writeString は長さ前置 (6+UTF16LE) と NUL を書き readString が往復する', () => {
    const w = new CtrlCmdWriter();
    w.writeString('あ'); // U+3042、UTF-16LE で 2 バイト
    const buf = w.toBuffer();
    // 期待: int(6+2)=8, 42 30, ushort 0
    assert.equal(buf.toString('hex'), '08000000' + '4230' + '0000');

    const r = new CtrlCmdReader(buf);
    assert.equal(r.readString(), 'あ');
    assert.equal(r.remaining, 0);
});

test('writeSystemTime は年・月・曜日・日・時・分・秒・毫秒の 16 バイトを書く', () => {
    const w = new CtrlCmdWriter();
    w.writeSystemTime(T2026); // 2026-05-01 20:00 JST (金曜)
    const buf = w.toBuffer();
    assert.equal(buf.length, 16);
    assert.equal(buf.readUIntLE(0, 2), 2026); // 年
    assert.equal(buf.readUIntLE(2, 2), 5); // 月
    assert.equal(buf.readUIntLE(4, 2), 5); // 曜日 (金 = isoweekday 5)
    assert.equal(buf.readUIntLE(6, 2), 1); // 日
    assert.equal(buf.readUIntLE(8, 2), 20); // 時
    assert.equal(buf.readUIntLE(10, 2), 0); // 分
    assert.equal(buf.readUIntLE(12, 2), 0); // 秒
    assert.equal(buf.readUIntLE(14, 2), 0); // 毫秒
});

test('SYSTEMTIME の曜日は参照実装と同じ計算 (日曜 0、月曜 1 ～ 土曜 6)', () => {
    // 2026-05-03 は日曜、05-04 月曜、05-09 土曜
    assert.equal(edcbUnixMsToSystemTime(Date.parse('2026-05-03T12:00:00+09:00')).dayOfWeek, 0);
    assert.equal(edcbUnixMsToSystemTime(Date.parse('2026-05-04T12:00:00+09:00')).dayOfWeek, 1);
    assert.equal(edcbUnixMsToSystemTime(Date.parse('2026-05-09T12:00:00+09:00')).dayOfWeek, 6);
});

test('SYSTEMTIME 変換はサーバのタイムゾーンに依存しない (UTC+9 固定)', () => {
    const before = process.env.TZ;
    try {
        // 極端なタイムゾーンでも JST 基準の成分は変わらない
        process.env.TZ = 'Pacific/Honolulu';
        const parts = edcbUnixMsToSystemTime(T2026);
        assert.equal(parts.year, 2026);
        assert.equal(parts.month, 5);
        assert.equal(parts.day, 1);
        assert.equal(parts.hour, 20);
        process.env.TZ = 'Pacific/Kiritimati';
        const parts2 = edcbUnixMsToSystemTime(T2026);
        assert.deepEqual(parts2, parts);
    } finally {
        if (before === undefined) {
            delete process.env.TZ;
        } else {
            process.env.TZ = before;
        }
    }
});

test('不正な SYSTEMTIME は UNIX エポック (0) に落ちる', () => {
    // 月 13 は不正
    const ms = edcbSystemTimeToUnixMs({ year: 2026, month: 13, day: 1, hour: 0, minute: 0, second: 0 });
    assert.equal(ms, 0);
    // 正常な値は往復する
    const back = edcbSystemTimeToUnixMs({ year: 2026, month: 5, day: 1, hour: 20, minute: 0, second: 0 });
    assert.equal(back, T2026);
});

test('writeVector は長さ前置・要素数・要素列を書く', () => {
    const w = new CtrlCmdWriter();
    w.writeVector((w2, v) => { w2.writeUshort(v); }, [0x0102, 0x0304]);
    const buf = w.toBuffer();
    // 期待: int(8+4)=12, int(2), ushort 0x0102, ushort 0x0304
    assert.equal(buf.toString('hex'), '0c000000' + '02000000' + '0201' + '0403');
});

test('writeLong / readLong は int64 を往復する', () => {
    const w = new CtrlCmdWriter();
    w.writeLong(1234567890123n);
    w.writeLong(-1n);
    const buf = w.toBuffer();
    const r = new CtrlCmdReader(buf);
    assert.equal(r.readLong(), 1234567890123n);
    assert.equal(r.readLong(), -1n);
});

test('範囲外読み取りは例外 (無限ループや巨大確保をしない)', () => {
    // 不正な読み取りは例外
    const short = Buffer.from([0x01]);
    assert.throws(() => { new CtrlCmdReader(short).readUshort(); }, CtrlCmdCodecError); // 残り 1 バイト
    const buf = Buffer.from([0x01, 0x02]);
    const r = new CtrlCmdReader(buf);
    assert.throws(() => { r.readInt(); }, CtrlCmdCodecError); // 残り 2 バイト
    assert.throws(() => { r.readLong(); }, CtrlCmdCodecError);

    // 不正な文字列サイズ (前置が小さすぎる)
    const bad = Buffer.alloc(8);
    bad.writeIntLE(3, 0, 4); // vs=3 < 6
    assert.throws(() => { new CtrlCmdReader(bad).readString(); }, CtrlCmdCodecError);

    // 不正なベクトルサイズ (vs<8)
    const badVec = Buffer.alloc(8);
    badVec.writeIntLE(4, 0, 4);
    badVec.writeIntLE(0, 4, 4);
    assert.throws(() => { new CtrlCmdReader(badVec).readVector(x => x); }, CtrlCmdCodecError);

    // 不正な構造体サイズ (vs<4)
    const badStruct = Buffer.alloc(4);
    badStruct.writeIntLE(2, 0, 4);
    assert.throws(() => { new CtrlCmdReader(badStruct).readStructIntro(); }, CtrlCmdCodecError);
});

test('writeUshort / writeByte の範囲外は例外', () => {
    assert.throws(() => { new CtrlCmdWriter().writeUshort(65536); }, /out of range|範囲/);
    assert.throws(() => { new CtrlCmdWriter().writeByte(256); }, CtrlCmdCodecError);
    assert.throws(() => { new CtrlCmdWriter().writeByte(-1); }, CtrlCmdCodecError);
});

// --- 構造体: Python フィクスチャとの突合とラウンドトリップ ---

// フィクスチャ入力 (Python dict) を TS の EdcbReserveData へ変換する
function toRecFileSet(x) {
    return {
        recFolder: x.rec_folder ?? '',
        writePlugIn: x.write_plug_in ?? '',
        recNamePlugIn: x.rec_name_plug_in ?? '',
        rawUnusedString: '',
        rawTrailingBytes: Buffer.alloc(0),
    };
}

function toRecSetting(x) {
    return {
        recMode: x.rec_mode ?? 0,
        priority: x.priority ?? 0,
        tuijyuuFlag: x.tuijyuu_flag ?? false,
        serviceMode: x.service_mode ?? 0,
        pittariFlag: x.pittari_flag ?? false,
        batFilePath: x.bat_file_path ?? '',
        recFolderList: (x.rec_folder_list ?? []).map(toRecFileSet),
        suspendMode: x.suspend_mode ?? 0,
        rebootFlag: x.reboot_flag ?? false,
        useMarginFlag: x.start_margin != null && x.end_margin != null,
        startMargin: x.start_margin ?? 0,
        endMargin: x.end_margin ?? 0,
        continueRecFlag: x.continue_rec_flag ?? false,
        partialRecFlag: x.partial_rec_flag ?? 0,
        tunerId: x.tuner_id ?? 0,
        partialRecFolder: (x.partial_rec_folder ?? []).map(toRecFileSet),
        rawTrailingBytes: Buffer.alloc(0),
    };
}

function toReserve(input, trailingHex) {
    return {
        title: input.title ?? '',
        startTime: input.start_time ? Date.parse(input.start_time) : 0,
        durationSecond: input.duration_second ?? 0,
        stationName: input.station_name ?? '',
        onid: input.onid ?? 0,
        tsid: input.tsid ?? 0,
        sid: input.sid ?? 0,
        eid: input.eid ?? 0,
        comment: input.comment ?? '',
        reserveId: input.reserve_id ?? 0,
        overlapMode: input.overlap_mode ?? 0,
        startTimeEpg: input.start_time_epg ? Date.parse(input.start_time_epg) : 0,
        recSetting: toRecSetting(input.rec_setting ?? {}),
        recFileNameList: input.rec_file_name_list ?? [],
        rawByteAfterReserveId: 0,
        rawStringAfterOverlapMode: '',
        rawIntAfterRecSetting: 0,
        rawTrailingInt: 0,
        rawTrailingBytes: Buffer.from(trailingHex ?? '', 'hex'),
    };
}

test('ReserveData の書き込みが Python 参照実装の出力と完全一致する', () => {
    for (const c of FIXTURE.cases) {
        const w = new CtrlCmdWriter();
        writeReserveData(w, toReserve(c.input, c.trailingHex));
        assert.equal(w.toBuffer().toString('hex'), c.hex, `${c.name}: write mismatch`);
    }
});

test('ReserveData の読み書きラウンドトリップが元バイト列と完全一致する (未知末尾バイト含む)', () => {
    for (const c of FIXTURE.cases) {
        const original = Buffer.from(c.hex, 'hex');
        const v = readReserveData(new CtrlCmdReader(original));
        const w = new CtrlCmdWriter();
        writeReserveData(w, v);
        assert.equal(w.toBuffer().toString('hex'), c.hex, `${c.name}: roundtrip mismatch`);
    }
});

test('未知の末尾バイトは構造体内で保持され書き戻される', () => {
    const trailingCase = FIXTURE.cases.find((c) => c.name === 'trailing');
    const original = Buffer.from(trailingCase.hex, 'hex');
    const v = readReserveData(new CtrlCmdReader(original));
    assert.equal(v.rawTrailingBytes.toString('hex'), 'deadbeef');
});

test('マージンフラグが 0 でもマージン値は保持される', () => {
    // 参照の書き側は値の存在からフラグを導くが、TS は生値を保持する
    const base = toReserve(FIXTURE.cases.find((c) => c.name === 'full').input, '');
    base.recSetting.useMarginFlag = false;
    base.recSetting.startMargin = 123;
    base.recSetting.endMargin = 456;
    const w = new CtrlCmdWriter();
    writeReserveData(w, base);
    const back = readReserveData(new CtrlCmdReader(w.toBuffer()));
    assert.equal(back.recSetting.useMarginFlag, false);
    assert.equal(back.recSetting.startMargin, 123);
    assert.equal(back.recSetting.endMargin, 456);
});

// --- クライアント: 偽 TCP サーバへの要求バイト列と応答解析 ---

test('enumReserve は CMD 2011 (CMD_VER 付き) を送り応答を解析する', async () => {
    let captured = null;
    const server = await startCtrlServer((req, socket) => {
        captured = req;
        // 応答: ver 5 + ReserveData 1 件
        const bw = new CtrlCmdWriter();
        bw.writeUshort(EDCB_CTRL_CMD_VER);
        bw.writeVector(writeReserveData, [toReserve(FIXTURE.cases[0].input, '')]);
        socket.end(frameResponse(1, bw.toBuffer()));
    });
    const client = new CtrlCmdClient({ host: '127.0.0.1', port: portOf(server) }, 2000);
    try {
        const list = await client.enumReserve();
        assert.equal(list.length, 1);
        assert.equal(list[0].title, 'テスト番組');
        assert.equal(list[0].reserveId, 42);
        // 要求バイト列: cmd 2011, ver 5, 本文なし
        assert.equal(captured.toString('hex'), expectedRequest(2011, true).toString('hex'));
    } finally {
        server.close();
    }
});

test('addReserve / chgReserve は CMD 2013 / 2015 (CMD_VER 付き) を送る', async () => {
    const seen = [];
    const server = await startCtrlServer((req, socket) => {
        seen.push(req);
        socket.end(frameResponse(1, Buffer.alloc(0)));
    });
    const client = new CtrlCmdClient({ host: '127.0.0.1', port: portOf(server) }, 2000);
    try {
        const list = [toReserve(FIXTURE.cases[0].input, '')];
        await client.addReserve(list);
        await client.chgReserve(list);
        assert.equal(seen[0].toString('hex'), expectedRequest(2013, true, (w) => { w.writeVector(writeReserveData, list); }).toString('hex'));
        assert.equal(seen[1].toString('hex'), expectedRequest(2015, true, (w) => { w.writeVector(writeReserveData, list); }).toString('hex'));
    } finally {
        server.close();
    }
});

test('delReserve は CMD 1014 (CMD_VER なし) を送る', async () => {
    let captured = null;
    const server = await startCtrlServer((req, socket) => {
        captured = req;
        socket.end(frameResponse(1, Buffer.alloc(0)));
    });
    const client = new CtrlCmdClient({ host: '127.0.0.1', port: portOf(server) }, 2000);
    try {
        await client.delReserve([7, 8]);
        assert.equal(captured.toString('hex'), expectedRequest(1014, false, (w) => { w.writeVector((w2, id) => { w2.writeInt(id); }, [7, 8]); }).toString('hex'));
    } finally {
        server.close();
    }
});

test('enumService は CMD 1021 (CMD_VER なし) を送り応答を解析する', async () => {
    let captured = null;
    const server = await startCtrlServer((req, socket) => {
        captured = req;
        // 応答: ServiceInfo 1 件 (構造体前置付き)
        const bw = new CtrlCmdWriter();
        bw.writeVector((w, s) => {
            const sp = w.reserveLengthPlaceholder();
            w.writeUshort(s.onid);
            w.writeUshort(s.tsid);
            w.writeUshort(s.sid);
            w.writeByte(s.serviceType);
            w.writeByte(s.partialReceptionFlag);
            w.writeString(s.serviceProviderName);
            w.writeString(s.serviceName);
            w.writeString(s.networkName);
            w.writeString(s.tsName);
            w.writeByte(s.remoteControlKeyId);
            w.patchLength(sp, w.length - sp);
        }, [{
            onid: 1, tsid: 2, sid: 3, serviceType: 1, partialReceptionFlag: 0,
            serviceProviderName: 'P', serviceName: 'S', networkName: 'N', tsName: 'T', remoteControlKeyId: 0,
        }]);
        socket.end(frameResponse(1, bw.toBuffer()));
    });
    const client = new CtrlCmdClient({ host: '127.0.0.1', port: portOf(server) }, 2000);
    try {
        const list = await client.enumService();
        assert.equal(list.length, 1);
        assert.equal(list[0].serviceName, 'S');
        assert.equal(captured.toString('hex'), expectedRequest(1021, false).toString('hex'));
    } finally {
        server.close();
    }
});

test('enumPgInfoEx は CMD 1029 の int64 ベクトル送り応答を解析する', async () => {
    let captured = null;
    const server = await startCtrlServer((req, socket) => {
        captured = req;
        // 応答: ServiceEventInfo 1 件 (サービス + イベント 1 件、いずれも構造体前置付き)
        const bw = new CtrlCmdWriter();
        bw.writeVector((w, sei) => {
            const sep = w.reserveLengthPlaceholder();
            // service_info
            const sp = w.reserveLengthPlaceholder();
            w.writeUshort(sei.serviceInfo.onid);
            w.writeUshort(sei.serviceInfo.tsid);
            w.writeUshort(sei.serviceInfo.sid);
            w.writeByte(sei.serviceInfo.serviceType);
            w.writeByte(sei.serviceInfo.partialReceptionFlag);
            w.writeString(sei.serviceInfo.serviceProviderName);
            w.writeString(sei.serviceInfo.serviceName);
            w.writeString(sei.serviceInfo.networkName);
            w.writeString(sei.serviceInfo.tsName);
            w.writeByte(sei.serviceInfo.remoteControlKeyId);
            w.patchLength(sp, w.length - sp);
            // event_list
            w.writeVector((w2, ev) => {
                const ep = w2.reserveLengthPlaceholder();
                w2.writeUshort(ev.onid);
                w2.writeUshort(ev.tsid);
                w2.writeUshort(ev.sid);
                w2.writeUshort(ev.eid);
                w2.writeByte(ev.hasStartTime ? 1 : 0);
                w2.writeSystemTime(ev.startTime);
                w2.writeByte(ev.hasDuration ? 1 : 0);
                w2.writeInt(ev.durationSec);
                // short_info (前置が構造体サイズ。存在しないときは前置 4)
                const sh = w2.reserveLengthPlaceholder();
                w2.writeString(ev.shortEventName ?? '');
                w2.writeString('');
                w2.patchLength(sh, w2.length - sh);
                // 残り部分構造体は無し (前置 4)
                for (let i = 0; i < 6; i++) {
                    w2.writeInt(4);
                }
                w2.writeByte(0); // free_ca_flag
                w2.patchLength(ep, w2.length - ep);
            }, sei.eventList);
            w.patchLength(sep, w.length - sep);
        }, [{
            serviceInfo: {
                onid: 1, tsid: 2, sid: 3, serviceType: 1, partialReceptionFlag: 0,
                serviceProviderName: 'P', serviceName: 'S', networkName: 'N', tsName: 'T', remoteControlKeyId: 0,
            },
            eventList: [{
                onid: 1, tsid: 2, sid: 3, eid: 9,
                hasStartTime: true, startTime: T2026,
                hasDuration: true, durationSec: 1800,
                shortEventName: '番組名',
            }],
        }]);
        socket.end(frameResponse(1, bw.toBuffer()));
    });
    const client = new CtrlCmdClient({ host: '127.0.0.1', port: portOf(server) }, 2000);
    try {
        const list = await client.enumPgInfoEx([0n, 123456789n]);
        assert.equal(list.length, 1);
        assert.equal(list[0].serviceInfo.serviceName, 'S');
        assert.equal(list[0].eventList.length, 1);
        assert.equal(list[0].eventList[0].eid, 9);
        assert.equal(list[0].eventList[0].shortEventName, '番組名');
        assert.equal(list[0].eventList[0].startTime, T2026);
        // 要求バイト列: cmd 1029, int64 ベクトル
        assert.equal(captured.toString('hex'), expectedRequest(1029, false, (w) => { w.writeVector((w2, v) => { w2.writeLong(v); }, [0n, 123456789n]); }).toString('hex'));
    } finally {
        server.close();
    }
});

// --- クライアント: 失敗系 ---

test('応答の ret が成功でなければ例外', async () => {
    const server = await startCtrlServer((req, socket) => {
        socket.end(frameResponse(2, Buffer.alloc(0))); // ret=2 (失敗)
    });
    const client = new CtrlCmdClient({ host: '127.0.0.1', port: portOf(server) }, 2000);
    try {
        await assert.rejects(() => { return client.enumReserve(); }, (err) => {
            assert.ok(err instanceof CtrlCmdError);
            assert.match(err.message, /ret=2/);
            return true;
        });
    } finally {
        server.close();
    }
});

test('応答の版が CMD_VER 未満なら例外', async () => {
    const server = await startCtrlServer((req, socket) => {
        const bw = new CtrlCmdWriter();
        bw.writeUshort(4); // ver 4 < 5
        socket.end(frameResponse(1, bw.toBuffer()));
    });
    const client = new CtrlCmdClient({ host: '127.0.0.1', port: portOf(server) }, 2000);
    try {
        await assert.rejects(() => { return client.enumReserve(); }, /版/);
    } finally {
        server.close();
    }
});

test('応答途中の切断は例外', async () => {
    const server = await startCtrlServer((req, socket) => {
        // ヘッダだけ送って切断 (本文は来ない)
        const head = Buffer.alloc(8);
        head.writeIntLE(1, 0, 4);
        head.writeIntLE(100, 4, 4); // size=100 だが本文なし
        socket.write(head);
        socket.end();
    });
    const client = new CtrlCmdClient({ host: '127.0.0.1', port: portOf(server) }, 2000);
    try {
        await assert.rejects(() => { return client.enumReserve(); }, /閉じ/);
    } finally {
        server.close();
    }
});

test('タイムアウトは注入した短い時間で発火する', async () => {
    const server = await startCtrlServer(() => {
        // 応答しない
    });
    const client = new CtrlCmdClient({ host: '127.0.0.1', port: portOf(server) }, 150);
    try {
        const started = Date.now();
        await assert.rejects(() => { return client.enumReserve(); }, /タイムアウト/);
        assert.ok(Date.now() - started < 2000);
    } finally {
        server.close();
    }
});

test('過大な応答サイズは拒否する', async () => {
    const server = await startCtrlServer((req, socket) => {
        const head = Buffer.alloc(8);
        head.writeIntLE(1, 0, 4);
        head.writeIntLE(EDCB_CTRL_CMD_MAX_RESPONSE_BYTES + 1, 4, 4); // 上限超
        socket.write(head);
        socket.end();
    });
    const client = new CtrlCmdClient({ host: '127.0.0.1', port: portOf(server) }, 2000);
    try {
        await assert.rejects(() => { return client.enumReserve(); }, /上限|超える/);
    } finally {
        server.close();
    }
});

// --- parseCtrlUrl ---

test('parseCtrlUrl は tcp スキームとポート既定値を扱う', () => {
    assert.deepEqual(parseCtrlUrl('tcp://host:4510'), { host: 'host', port: 4510 });
    assert.deepEqual(parseCtrlUrl('tcp://host'), { host: 'host', port: EDCB_CTRL_CMD_DEFAULT_PORT });
    assert.deepEqual(parseCtrlUrl('tcp://127.0.0.1:1234'), { host: '127.0.0.1', port: 1234 });
    assert.equal(EDCB_CTRL_CMD_DEFAULT_PORT, 4510);
});

test('parseCtrlUrl は tcp 以外と不正ポートを拒否する', () => {
    assert.throws(() => { parseCtrlUrl('http://host:4510'); }, CtrlCmdError);
    assert.throws(() => { parseCtrlUrl('host:4510'); }, CtrlCmdError);
    assert.throws(() => { parseCtrlUrl('tcp://host:0'); }, CtrlCmdError);
    assert.throws(() => { parseCtrlUrl('tcp://host:70000'); }, CtrlCmdError);
    assert.throws(() => { parseCtrlUrl('tcp://'); }, CtrlCmdError);
    assert.throws(() => { parseCtrlUrl('tcp://host:abc'); }, CtrlCmdError);
});

// --- 通知取得 (CMD 2200。ロングポーリング) ---

// 通知 1 件の応答本文 (ver 5 + 構造体) を組み立てる
function notifyBody({ notifyId, count, param1 = 0, param2 = 0, text = '' }) {
    const inner = new CtrlCmdWriter();
    inner.writeUint(notifyId);
    inner.writeSystemTime(Date.UTC(2026, 11, 12, 1, 2, 3));
    inner.writeUint(param1);
    inner.writeUint(param2);
    inner.writeUint(count);
    inner.writeString(text);
    inner.writeString('');
    inner.writeString('');
    const innerBuf = inner.toBuffer();
    const bw = new CtrlCmdWriter();
    bw.writeUshort(EDCB_CTRL_CMD_VER);
    bw.writeInt(innerBuf.length + 4);
    return Buffer.concat([bw.toBuffer(), innerBuf]);
}

test('getNotifySrvInfo は CMD 2200 (CMD_VER 付き) に対象カウントを載せて送り、通知を解析する', async () => {
    let captured = null;
    const server = await startCtrlServer((req, socket) => {
        captured = req;
        socket.end(frameResponse(1, notifyBody({ notifyId: 2, count: 16, param1: 7, text: '予約更新' })));
    });
    const client = new CtrlCmdClient({ host: '127.0.0.1', port: portOf(server) }, 2000);
    try {
        const info = await client.getNotifySrvInfo(15, 2000);
        assert.equal(info.notifyId, 2);
        assert.equal(info.count, 16);
        assert.equal(info.param1, 7);
        assert.equal(info.param4, '予約更新');
        // 要求: cmd 2200, 本文 = ver(ushort 5) + target_count(uint 15)
        const body = Buffer.alloc(6);
        body.writeUIntLE(EDCB_CTRL_CMD_VER, 0, 2);
        body.writeUIntLE(15, 2, 4);
        const head = Buffer.alloc(8);
        head.writeIntLE(2200, 0, 4);
        head.writeIntLE(body.length, 4, 4);
        assert.equal(captured.toString('hex'), Buffer.concat([head, body]).toString('hex'));
    } finally {
        server.close();
    }
});

test('getNotifySrvInfo は通知が来ないまま待ち時間が過ぎたら null (エラーにしない)', async () => {
    const server = await startCtrlServer(() => {
        // 応答しない (ロングポーリングで保留)
    });
    const client = new CtrlCmdClient({ host: '127.0.0.1', port: portOf(server) }, 15000);
    try {
        const started = Date.now();
        assert.equal(await client.getNotifySrvInfo(5, 150), null);
        assert.ok(Date.now() - started < 2000);
    } finally {
        server.close();
        server.closeAllConnections?.();
    }
});

test('getNotifySrvInfo は ret が失敗や接続断なら例外', async () => {
    const failing = await startCtrlServer((req, socket) => socket.end(frameResponse(0, Buffer.alloc(0))));
    const c1 = new CtrlCmdClient({ host: '127.0.0.1', port: portOf(failing) }, 2000);
    try {
        await assert.rejects(() => c1.getNotifySrvInfo(0, 2000), CtrlCmdError);
    } finally {
        failing.close();
    }
});

// --- チューナーの状態 (CMD 1066 / 1016) ---

const { readTunerProcessStatusInfo, readTunerReserveInfo } = require('../../dist/model/api/edcb/ctrlcmd/CtrlCmdStructs');

function tunerProcessBytes({ tunerId, drop, scramble, signal, rec, epg }) {
    const w = new CtrlCmdWriter();
    const inner = new CtrlCmdWriter();
    inner.writeUint(tunerId);
    inner.writeInt(1234);
    inner.writeLong(BigInt(drop));
    inner.writeLong(BigInt(scramble));
    const f = Buffer.alloc(4);
    f.writeFloatLE(signal, 0);
    inner.writeUint(f.readUInt32LE(0));
    inner.writeInt(0);
    inner.writeInt(13);
    inner.writeInt(32391);
    inner.writeInt(7);
    inner.writeByte(rec ? 1 : 0);
    inner.writeByte(epg ? 1 : 0);
    inner.writeUshort(0);
    const innerBuf = inner.toBuffer();
    w.writeInt(innerBuf.length + 4);
    return Buffer.concat([w.toBuffer(), innerBuf]);
}

test('enumTunerProcess は CMD 1066 (版なし) を送り、ドロップ・スクランブル・信号レベル・録画中フラグを解析する', async () => {
    let captured = null;
    const server = await startCtrlServer((req, socket) => {
        captured = req;
        const items = Buffer.concat([
            tunerProcessBytes({ tunerId: 0x10001, drop: 5, scramble: 2, signal: 23.5, rec: true, epg: false }),
            tunerProcessBytes({ tunerId: 0x10002, drop: 0, scramble: 0, signal: 0, rec: false, epg: true }),
        ]);
        const head = Buffer.alloc(8);
        head.writeIntLE(8 + items.length, 0, 4);
        head.writeIntLE(2, 4, 4);
        socket.end(frameResponse(1, Buffer.concat([head, items])));
    });
    const client = new CtrlCmdClient({ host: '127.0.0.1', port: portOf(server) }, 2000);
    try {
        const list = await client.enumTunerProcess();
        assert.equal(list.length, 2);
        assert.equal(list[0].tunerId, 0x10001);
        assert.equal(list[0].drop, 5n);
        assert.equal(list[0].scramble, 2n);
        assert.equal(list[0].signalLevel, 23.5);
        assert.equal(list[0].recFlag, true);
        assert.equal(list[0].epgCapFlag, false);
        assert.equal(list[1].epgCapFlag, true);
        assert.equal(captured.toString('hex'), expectedRequest(1066, false).toString('hex'));
    } finally {
        server.close();
    }
});

test('enumTunerProcess は 0 件でも空配列を返す', async () => {
    const server = await startCtrlServer((req, socket) => {
        const head = Buffer.alloc(8);
        head.writeIntLE(8, 0, 4);
        head.writeIntLE(0, 4, 4);
        socket.end(frameResponse(1, head));
    });
    const client = new CtrlCmdClient({ host: '127.0.0.1', port: portOf(server) }, 2000);
    try {
        assert.deepEqual(await client.enumTunerProcess(), []);
    } finally {
        server.close();
    }
});

test('enumTunerReserve は CMD 1016 を送り、チューナー名と割り当ての予約 ID を解析する', async () => {
    let captured = null;
    const server = await startCtrlServer((req, socket) => {
        captured = req;
        const inner = new CtrlCmdWriter();
        inner.writeUint(3);
        inner.writeString('BonDriver_X.dll');
        inner.writeVector((w, id) => w.writeInt(id), [11, 22]);
        const innerBuf = inner.toBuffer();
        const one = new CtrlCmdWriter();
        one.writeInt(innerBuf.length + 4);
        const items = Buffer.concat([one.toBuffer(), innerBuf]);
        const head = Buffer.alloc(8);
        head.writeIntLE(8 + items.length, 0, 4);
        head.writeIntLE(1, 4, 4);
        socket.end(frameResponse(1, Buffer.concat([head, items])));
    });
    const client = new CtrlCmdClient({ host: '127.0.0.1', port: portOf(server) }, 2000);
    try {
        const list = await client.enumTunerReserve();
        assert.deepEqual(list, [{ tunerId: 3, tunerName: 'BonDriver_X.dll', reserveIds: [11, 22] }]);
        assert.equal(captured.toString('hex'), expectedRequest(1016, false).toString('hex'));
    } finally {
        server.close();
    }
});

// --- 録画済み情報・自動予約 (CMD 2020 / 2024 / 2131 / 2141) ---

function recInfoBytes(v) {
    const inner = new CtrlCmdWriter();
    inner.writeInt(v.id);
    inner.writeString(v.path);
    inner.writeString(v.title);
    inner.writeSystemTime(v.startTime);
    inner.writeUint(v.durationSec);
    inner.writeString(v.service);
    inner.writeUshort(1);
    inner.writeUshort(2);
    inner.writeUshort(3);
    inner.writeUshort(4);
    inner.writeLong(BigInt(v.drops));
    inner.writeLong(BigInt(v.scrambles));
    inner.writeInt(v.recStatus);
    inner.writeSystemTime(v.startTime);
    inner.writeString(v.comment);
    inner.writeString(v.programInfo ?? '');
    inner.writeString(v.errInfo ?? '');
    inner.writeByte(v.protect ? 1 : 0);
    const innerBuf = inner.toBuffer();
    const head = new CtrlCmdWriter();
    head.writeInt(innerBuf.length + 4);
    return Buffer.concat([head.toBuffer(), innerBuf]);
}

function versionedVector(items) {
    const body = Buffer.concat(items);
    const head = Buffer.alloc(8);
    head.writeIntLE(8 + body.length, 0, 4);
    head.writeIntLE(items.length, 4, 4);
    const ver = Buffer.alloc(2);
    ver.writeUIntLE(EDCB_CTRL_CMD_VER, 0, 2);
    return Buffer.concat([ver, head, body]);
}

test('enumRecInfoBasic は CMD 2020 を送り、録画結果の状態・コメント・ドロップを解析する。getRecInfo は CMD 2024 に ID を載せ、ログを含めて返す', async () => {
    const start = Date.UTC(2026, 11, 12, 1, 0, 0);
    let list = null;
    const seen = [];
    const server = await startCtrlServer((req, socket) => {
        const cmd = req.readIntLE(0, 4);
        seen.push(req.toString('hex'));
        if (cmd === 2020) {
            list = [
                recInfoBytes({ id: 7, path: 'F:\\EDCB\\a.ts', title: 'あ', startTime: start, durationSec: 1800, service: 'NHK', drops: 5, scrambles: 1, recStatus: 7, comment: 'チューナー不足のため失敗しました' }),
            ];
            socket.end(frameResponse(1, versionedVector(list)));
        } else {
            const one = recInfoBytes({ id: 7, path: 'F:\\EDCB\\a.ts', title: 'あ', startTime: start, durationSec: 1800, service: 'NHK', drops: 5, scrambles: 1, recStatus: 7, comment: 'c', errInfo: 'Drop:5', programInfo: '番組' });
            const ver = Buffer.alloc(2);
            ver.writeUIntLE(EDCB_CTRL_CMD_VER, 0, 2);
            socket.end(frameResponse(1, Buffer.concat([ver, one])));
        }
    });
    const client = new CtrlCmdClient({ host: '127.0.0.1', port: portOf(server) }, 2000);
    try {
        const recs = await client.enumRecInfoBasic();
        assert.equal(recs.length, 1);
        assert.deepEqual(
            { id: recs[0].id, title: recs[0].title, dur: recs[0].durationSec, svc: recs[0].serviceName, drops: recs[0].drops, scr: recs[0].scrambles, st: recs[0].recStatus, c: recs[0].comment, sid: recs[0].sid, eid: recs[0].eid, protect: recs[0].protectFlag, start: recs[0].startTime },
            { id: 7, title: 'あ', dur: 1800, svc: 'NHK', drops: 5n, scr: 1n, st: 7, c: 'チューナー不足のため失敗しました', sid: 3, eid: 4, protect: false, start },
        );
        const detail = await client.getRecInfo(7);
        assert.equal(detail.errInfo, 'Drop:5');
        assert.equal(detail.programInfo, '番組');
        // 要求: 2020 は版のみ、2024 は版 + int(id)
        assert.equal(seen[0], expectedRequest(2020, true).toString('hex'));
        const body = Buffer.alloc(6);
        body.writeUIntLE(EDCB_CTRL_CMD_VER, 0, 2);
        body.writeIntLE(7, 2, 4);
        const head = Buffer.alloc(8);
        head.writeIntLE(2024, 0, 4);
        head.writeIntLE(6, 4, 4);
        assert.equal(seen[1], Buffer.concat([head, body]).toString('hex'));
    } finally {
        server.close();
    }
});

test('enumAutoAdd は検索条件 (キーワード・除外・無効・正規表現・局数・条件数) と予約件数を解析し、enumManualAdd は曜日・時刻を解析する', async () => {
    const recSetting = toReserve(FIXTURE.cases[0].input, '').recSetting;
    const content = () => {
        const w = new CtrlCmdWriter();
        w.writeInt(4 + 8);
        w.writeUshort(1);
        w.writeUshort(2);
        w.writeUshort(3);
        w.writeUshort(4);
        return w.toBuffer();
    };
    const vector = (items, writeEach) => {
        const w = new CtrlCmdWriter();
        w.writeVector(writeEach, items);
        return w.toBuffer();
    };
    const key = new CtrlCmdWriter();
    key.writeString('^!{999}C!{999}D!{100010020}ニュース');
    key.writeString('再');
    key.writeInt(1);
    key.writeInt(1);
    const keyHead = key.toBuffer();
    const contentVec = Buffer.concat([(() => { const h = Buffer.alloc(8); h.writeIntLE(8 + content().length * 2, 0, 4); h.writeIntLE(2, 4, 4); return h; })(), content(), content()]);
    const emptyVec = vector([], () => {});
    const svc = vector([1n, 2n, 3n], (w, v) => w.writeLong(v));
    const tail = new CtrlCmdWriter();
    tail.writeByte(1); // aimai
    tail.writeByte(0);
    tail.writeByte(0);
    tail.writeByte(0);
    tail.writeByte(0);
    tail.writeUshort(0);
    const keyBody = Buffer.concat([keyHead, contentVec, emptyVec, svc, vector([], () => {}), vector([], () => {}), tail.toBuffer()]);
    const keyStruct = new CtrlCmdWriter();
    keyStruct.writeInt(keyBody.length + 4);
    const keyAll = Buffer.concat([keyStruct.toBuffer(), keyBody]);
    const rs = new CtrlCmdWriter();
    writeRecSettingData(rs, recSetting);
    const addCount = new CtrlCmdWriter();
    addCount.writeInt(12);
    const idW = new CtrlCmdWriter();
    idW.writeInt(33);
    const autoBody = Buffer.concat([idW.toBuffer(), keyAll, rs.toBuffer(), addCount.toBuffer()]);
    const autoHead = new CtrlCmdWriter();
    autoHead.writeInt(autoBody.length + 4);
    const autoOne = Buffer.concat([autoHead.toBuffer(), autoBody]);

    const manual = new CtrlCmdWriter();
    manual.writeInt(44);
    manual.writeByte(0b0000110);
    manual.writeUint(7200);
    manual.writeUint(1800);
    manual.writeString('定例');
    manual.writeString('局');
    manual.writeUshort(1);
    manual.writeUshort(2);
    manual.writeUshort(3);
    const manualBody = Buffer.concat([manual.toBuffer(), rs.toBuffer()]);
    const manualHead = new CtrlCmdWriter();
    manualHead.writeInt(manualBody.length + 4);
    const manualOne = Buffer.concat([manualHead.toBuffer(), manualBody]);

    const server = await startCtrlServer((req, socket) => {
        const cmd = req.readIntLE(0, 4);
        socket.end(frameResponse(1, versionedVector([cmd === 2131 ? autoOne : manualOne])));
    });
    const client = new CtrlCmdClient({ host: '127.0.0.1', port: portOf(server) }, 2000);
    try {
        const autos = await client.enumAutoAdd();
        assert.equal(autos.length, 1);
        // 読んだ構造を書き戻すと、元のバイト列と完全に一致する (検索条件の読み飛ばした部分も保持)
        const rt = new CtrlCmdWriter();
        rt.writeVector(writeAutoAddData, autos);
        assert.equal(rt.toBuffer().toString('hex'), autoOne.length > 0 ? Buffer.concat([(() => { const h = Buffer.alloc(8); h.writeIntLE(8 + autoOne.length, 0, 4); h.writeIntLE(1, 4, 4); return h; })(), autoOne]).toString('hex') : '');
        assert.deepEqual(
            { id: autos[0].dataId, and: autos[0].andKey, not: autos[0].notKey, dis: autos[0].keyDisabled, cs: autos[0].caseSensitive, re: autos[0].regExp, title: autos[0].titleOnly, svc: autos[0].serviceKeys.map(String), content: autos[0].contentCount, aimai: autos[0].aimai, count: autos[0].addCount },
            { id: 33, and: 'ニュース', not: '再', dis: true, cs: true, re: true, title: true, svc: ['1', '2', '3'], content: 2, aimai: true, count: 12 },
        );
        assert.equal(autos[0].recSetting.priority, recSetting.priority);
        const manuals = await client.enumManualAdd();
        assert.deepEqual(
            { id: manuals[0].dataId, dow: manuals[0].dayOfWeekFlag, st: manuals[0].startTime, d: manuals[0].durationSecond, title: manuals[0].title, station: manuals[0].stationName, sid: manuals[0].sid },
            { id: 44, dow: 6, st: 7200, d: 1800, title: '定例', station: '局', sid: 3 },
        );
    } finally {
        server.close();
    }
});

// --- 書き込み系のコマンド (自動予約の変更・削除、録画結果の保護・削除、EPG 取得) ---

const { readAutoAddData, writeAutoAddData, readRecFileInfo, writeRecFileInfo } = require('../../dist/model/api/edcb/ctrlcmd/CtrlCmdStructs');

const okServer = (capture) => startCtrlServer((req, socket) => {
    capture.push(req);
    socket.end(frameResponse(1, Buffer.alloc(0)));
});

test('delAutoAdd (1033) と delRecInfo (1018) は版なしで ID のベクトルを送る。epgCapNow (1053) は本文なし', async () => {
    const seen = [];
    const server = await okServer(seen);
    const client = new CtrlCmdClient({ host: '127.0.0.1', port: portOf(server) }, 2000);
    try {
        await client.delAutoAdd([5, 6]);
        await client.delRecInfo([9]);
        await client.epgCapNow();
        const ids = (cmd, list) => {
            const w = new CtrlCmdWriter();
            w.writeVector((w2, id) => w2.writeInt(id), list);
            const body = w.toBuffer();
            const head = Buffer.alloc(8);
            head.writeIntLE(cmd, 0, 4);
            head.writeIntLE(body.length, 4, 4);
            return Buffer.concat([head, body]).toString('hex');
        };
        assert.equal(seen[0].toString('hex'), ids(1033, [5, 6]));
        assert.equal(seen[1].toString('hex'), ids(1018, [9]));
        assert.equal(seen[2].toString('hex'), expectedRequest(1053, false).toString('hex'));
    } finally {
        server.close();
    }
});

test('chgAutoAdd (2134) は読んだ構造をそのまま書き戻す (生の値を保持)。失敗の応答は例外', async () => {
    const recSetting = toReserve(FIXTURE.cases[0].input, '').recSetting;
    const original = {
        dataId: 33,
        andKey: 'ニュース',
        notKey: '再',
        keyDisabled: false,
        caseSensitive: false,
        regExp: true,
        titleOnly: true,
        serviceKeys: [],
        contentCount: 0,
        dateCount: 0,
        aimai: false,
        recSetting,
        addCount: 7,
        rawAndKey: '^!{999}ニュース',
        rawKeyRest: Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02]),
        rawTrailingBytes: Buffer.from([0xaa, 0xbb]),
    };
    const seen = [];
    const server = await okServer(seen);
    const client = new CtrlCmdClient({ host: '127.0.0.1', port: portOf(server) }, 2000);
    try {
        await client.chgAutoAdd([original]);
        const req = seen[0];
        assert.equal(req.readIntLE(0, 4), 2134);
        const r = new CtrlCmdReader(req.subarray(8));
        assert.equal(r.readUshort(), EDCB_CTRL_CMD_VER);
        // 要求の本文を、読み取り側で読み戻して同じ値になる
        const body = req.subarray(8 + 2);
        const raw = body;
        const w = new CtrlCmdWriter();
        w.writeVector(writeAutoAddData, [original]);
        assert.equal(raw.toString('hex'), w.toBuffer().toString('hex'));
        // 生の値 (キーワードの接頭辞・読み飛ばした検索条件・末尾) がそのまま入っている
        assert.ok(raw.includes(Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02])));
        assert.ok(raw.includes(Buffer.from([0xaa, 0xbb])));
    } finally {
        server.close();
    }
    const failing = await startCtrlServer((req, socket) => socket.end(frameResponse(0, Buffer.alloc(0))));
    const c2 = new CtrlCmdClient({ host: '127.0.0.1', port: portOf(failing) }, 2000);
    try {
        await assert.rejects(() => c2.chgAutoAdd([original]), CtrlCmdError);
    } finally {
        failing.close();
    }
});

test('chgProtectRecInfo (2019) は保護の印つきの録画済み情報を送る。writeRecFileInfo と readRecFileInfo は往復する', async () => {
    const start = Date.UTC(2026, 11, 12, 1, 0, 0);
    const info = { id: 7, recFilePath: 'F:\\EDCB\\a.ts', title: 'あ', startTime: start, durationSec: 1800, serviceName: 'NHK', onid: 1, tsid: 2, sid: 3, eid: 4, drops: 5n, scrambles: 1n, recStatus: 1, startTimeEpg: start, comment: '録画終了', programInfo: '番組', errInfo: 'ログ', protectFlag: true };
    const w = new CtrlCmdWriter();
    writeRecFileInfo(w, info, true);
    assert.deepEqual(readRecFileInfo(new CtrlCmdReader(w.toBuffer())), info);

    const seen = [];
    const server = await okServer(seen);
    const client = new CtrlCmdClient({ host: '127.0.0.1', port: portOf(server) }, 2000);
    try {
        await client.chgProtectRecInfo([info]);
        assert.equal(seen[0].readIntLE(0, 4), 2019);
        const r = new CtrlCmdReader(seen[0].subarray(8));
        assert.equal(r.readUshort(), EDCB_CTRL_CMD_VER);
        const list = r.readVector(readRecFileInfo);
        assert.equal(list.length, 1);
        assert.equal(list[0].protectFlag, true);
        assert.equal(list[0].errInfo, 'ログ');
    } finally {
        server.close();
    }
});

test('searchPg は CMD 1025 に検索条件 (録画済み確認の項目なし) を 1 件のベクトルで送り、空の応答を空配列にする', async () => {
    const seen = [];
    const server = await startCtrlServer((req, socket) => {
        seen.push(req);
        const head = Buffer.alloc(8);
        head.writeIntLE(8, 0, 4);
        head.writeIntLE(0, 4, 4);
        socket.end(frameResponse(1, head));
    });
    const client = new CtrlCmdClient({ host: '127.0.0.1', port: portOf(server) }, 2000);
    const { buildAutoAddKeyRest, buildAutoAddRawAndKey } = require('../../dist/model/api/edcb/ctrlcmd/CtrlCmdStructs');
    const spec = {
        andKey: 'ニュース', notKey: '再', keyDisabled: false, caseSensitive: true, regExp: false, titleOnly: true, contents: [{ contentNibble: 0x0602, userNibble: 0xffff }],
        dates: [], serviceKeys: [1n], aimai: false, notContent: false, notDate: false, freeCa: 0, durationMin: 0, durationMax: 0, chkRecEnd: true, chkRecDay: 6,
    };
    try {
        assert.deepEqual(await client.searchPg(spec), []);
        assert.equal(seen[0].readIntLE(0, 4), 1025);
        // 本文: ベクトル (長さ・件数) + 検索条件の構造体 (大きさ + キーワード + 残り。chk_rec_end / chk_rec_day は含まない)
        const withChk = buildAutoAddKeyRest(spec, true);
        const withoutChk = buildAutoAddKeyRest(spec, false);
        assert.equal(withChk.length - withoutChk.length, 3);
        const w = new CtrlCmdWriter();
        w.writeString(buildAutoAddRawAndKey(spec));
        const keyBytes = Buffer.concat([w.toBuffer(), withoutChk]);
        const body = seen[0].subarray(8);
        assert.equal(body.readIntLE(4, 4), 1); // 1 件
        assert.equal(body.readIntLE(8, 4), keyBytes.length + 4); // 構造体の大きさ (自身の 4 バイトを含む)
        assert.equal(body.subarray(12).toString('hex'), keyBytes.toString('hex'));
    } finally {
        server.close();
    }
});

const { splitEdcbNotKey, joinEdcbNotKey } = require('../../dist/model/api/edcb/ctrlcmd/CtrlCmdStructs');

test('メモと除外キーワードに分ける', () => {
    assert.deepStrictEqual(splitEdcbNotKey(':note:foo\\sbar 再放送'), { note: 'foo bar', exclude: '再放送' });
    assert.deepStrictEqual(splitEdcbNotKey(':note:全角\\mメモ'), { note: '全角\u3000メモ', exclude: '' });
    assert.deepStrictEqual(splitEdcbNotKey('再放送 字幕'), { note: '', exclude: '再放送 字幕' });
});

test('まとめ直すと元に戻る', () => {
    for (const raw of [':note:foo\\sbar 再放送', ':note:a\\\\b', ':note:x', '再放送']) {
        const { note, exclude } = splitEdcbNotKey(raw);
        assert.strictEqual(joinEdcbNotKey(note, exclude), raw);
    }
});
