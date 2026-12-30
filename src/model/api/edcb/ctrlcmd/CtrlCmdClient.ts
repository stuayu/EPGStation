// KonomiTV (MIT, Copyright (c) 2021-2026 tsukumi) の CtrlCmdUtil を移植した
// EDCB (EpgTimerSrv) CtrlCmd バイナリプロトコル (TCP) のクライアント。
// 参照: ref/CtrlCmdUtil.py の __sendCmd/__sendCmd2/__sendAndReceive と
// 各 send* メソッド。1 コマンド 1 接続で送受信する。

import * as net from 'node:net';
import { CtrlCmdReader, CtrlCmdWriter } from './CtrlCmdCodec';
import {
    buildAutoAddKeyRest,
    buildAutoAddRawAndKey,
    EdcbAutoAddKeySpec,
    EdcbEventInfo,
    EdcbAutoAddData,
    EdcbManualAutoAddData,
    EdcbNotifySrvInfo,
    EdcbRecFileInfo,
    EdcbReserveData,
    EdcbServiceEventInfo,
    EdcbServiceInfo,
    EdcbTunerProcessStatusInfo,
    EdcbTunerReserveInfo,
    readAutoAddData,
    writeAutoAddData,
    writeRecFileInfo,
    readManualAutoAddData,
    readNotifySrvInfo,
    readRecFileInfo,
    readReserveData,
    readEventInfo,
    readServiceEventInfo,
    readServiceInfo,
    readTunerProcessStatusInfo,
    readTunerReserveInfo,
    writeReserveData,
} from './CtrlCmdStructs';
import ICtrlCmdClient from './ICtrlCmdClient';

/** 応答の ret が成功を表す値 (参照: __CMD_SUCCESS) */
export const EDCB_CTRL_CMD_SUCCESS = 1;
/** バージョン付きコマンドが付す版 (参照: __CMD_VER) */
export const EDCB_CTRL_CMD_VER = 5;
/** port 省略時の既定ポート */
export const EDCB_CTRL_CMD_DEFAULT_PORT = 4510;
/** 既定のタイムアウト (ms)。参照の __connect_timeout_sec = 15. に対応 */
export const EDCB_CTRL_CMD_TIMEOUT_MS = 15_000;
/** 応答本文の最大サイズ (64MiB) */
export const EDCB_CTRL_CMD_MAX_RESPONSE_BYTES = 64 * 1024 * 1024;

// 使うコマンドのみ (参照の __CMD_EPG_SRV_* から該当分)
const CMD_EPG_SRV_DEL_RESERVE = 1014;
const CMD_EPG_SRV_ENUM_TUNER_RESERVE = 1016;
const CMD_EPG_SRV_ENUM_TUNER_PROCESS = 1066;
const CMD_EPG_SRV_ENUM_SERVICE = 1021;
const CMD_EPG_SRV_ENUM_PG_INFO_EX = 1029;
const CMD_EPG_SRV_ENUM_RESERVE2 = 2011;
const CMD_EPG_SRV_DEL_RECINFO = 1018;
const CMD_EPG_SRV_DEL_AUTO_ADD = 1033;
const CMD_EPG_SRV_EPG_CAP_NOW = 1053;
const CMD_EPG_SRV_CHG_PROTECT_RECINFO2 = 2019;
const CMD_EPG_SRV_ADD_AUTO_ADD2 = 2132;
const CMD_EPG_SRV_CHG_AUTO_ADD2 = 2134;
const CMD_EPG_SRV_SEARCH_PG = 1025;
const CMD_EPG_SRV_ENUM_RECINFO_BASIC2 = 2020;
const CMD_EPG_SRV_GET_RECINFO2 = 2024;
const CMD_EPG_SRV_ENUM_AUTO_ADD2 = 2131;
const CMD_EPG_SRV_ENUM_MANU_ADD2 = 2141;
const CMD_EPG_SRV_GET_STATUS_NOTIFY2 = 2200;
const CMD_EPG_SRV_ADD_RESERVE2 = 2013;
const CMD_EPG_SRV_CHG_RESERVE2 = 2015;

/** 接続先 (ホストとポート) */
export interface EdcbCtrlCmdEndpoint {
    host: string;
    port: number;
}

/** CtrlCmd との通信・パースに失敗したときに投げるエラー */
export class CtrlCmdError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'CtrlCmdError';
    }
}

/** 応答待ちのタイムアウト (通知待ちでは「変更なし」の正常な結果として扱う) */
export class CtrlCmdTimeoutError extends CtrlCmdError {
    constructor(message: string) {
        super(message);
        this.name = 'CtrlCmdTimeoutError';
    }
}

/**
 * "tcp://host:port" 形式の接続先文字列を解析する。
 * tcp 以外は拒否し、port 省略時は 4510。
 * @param url: string
 * @return EdcbCtrlCmdEndpoint
 * @throws CtrlCmdError
 */
export const parseCtrlUrl = (url: string): EdcbCtrlCmdEndpoint => {
    const trimmed = url.trim();
    const prefix = 'tcp://';
    if (trimmed.slice(0, prefix.length).toLowerCase() !== prefix) {
        throw new CtrlCmdError(`CtrlCmd URL は tcp:// で始まる必要がある: ${url}`);
    }

    let rest = trimmed.slice(prefix.length);
    // パスやクエリが付いても先頭の host[:port] だけを使う
    const slash = rest.search(/[/?#]/u);
    if (slash >= 0) {
        rest = rest.slice(0, slash);
    }
    if (rest === '') {
        throw new CtrlCmdError(`CtrlCmd URL にホストがない: ${url}`);
    }

    // IPv6 想定で最後のコロンをポート区切りとして扱う
    const colon = rest.lastIndexOf(':');
    let host: string;
    let port: number;
    if (colon >= 0) {
        host = rest.slice(0, colon);
        const portText = rest.slice(colon + 1);
        if (portText === '') {
            port = EDCB_CTRL_CMD_DEFAULT_PORT;
        } else if (!/^\d+$/u.test(portText)) {
            throw new CtrlCmdError(`CtrlCmd URL のポートが不正: ${portText}`);
        } else {
            port = Number.parseInt(portText, 10);
        }
    } else {
        host = rest;
        port = EDCB_CTRL_CMD_DEFAULT_PORT;
    }

    if (host === '') {
        throw new CtrlCmdError(`CtrlCmd URL にホストがない: ${url}`);
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new CtrlCmdError(`CtrlCmd URL のポートが範囲外: ${port}`);
    }
    return { host, port };
};

/**
 * EDCB (EpgTimerSrv) の CtrlCmd インタフェースと通信するクライアント。
 * node:net で 1 コマンド 1 接続。既定タイムアウト 15 秒、応答上限 64MiB、
 * 応答の ret が成功でなければ例外。
 */
export class CtrlCmdClient implements ICtrlCmdClient {
    private readonly endpoint: EdcbCtrlCmdEndpoint;
    private readonly timeoutMs: number;

    /**
     * @param endpoint: EdcbCtrlCmdEndpoint 接続先
     * @param timeoutMs: number タイムアウト (ms)。省略時 15 秒
     */
    constructor(endpoint: EdcbCtrlCmdEndpoint, timeoutMs: number = EDCB_CTRL_CMD_TIMEOUT_MS) {
        this.endpoint = endpoint;
        this.timeoutMs = timeoutMs;
    }

    /**
     * リクエストバイト列を組み立てる (参照: __sendCmd/__sendCmd2)。
     * 先頭に cmd (int) とサイズ前置 (int、後で埋める)、バージョン付きなら
     * CMD_VER (ushort) を置き、その後にペイロードを書く。
     * @param cmd: number
     * @param versioned: boolean true で CMD_VER を付す
     * @param writePayload: (w: CtrlCmdWriter) => void | undefined
     * @return Buffer
     */
    private buildRequest(cmd: number, versioned: boolean, writePayload?: (w: CtrlCmdWriter) => void): Buffer {
        const w = new CtrlCmdWriter();
        w.writeInt(cmd);
        w.writeInt(0); // サイズ前置のプレースホルダ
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

    /**
     * リクエストを送って応答本文を受け取る (参照: __sendAndReceive)。
     * 先頭 8 バイトが ret (int) とサイズ (int)、続いてサイズバイトの本文。
     * @param request: Buffer
     * @return Promise<{ ret: number; body: Buffer }>
     * @throws CtrlCmdError
     */
    private sendAndReceive(
        request: Buffer,
        timeoutMs: number = this.timeoutMs,
    ): Promise<{ ret: number; body: Buffer }> {
        return new Promise<{ ret: number; body: Buffer }>((resolve, reject) => {
            const socket = net.connect({ host: this.endpoint.host, port: this.endpoint.port });
            const chunks: Buffer[] = [];
            let received = 0;
            let header: { ret: number; size: number } | null = null;
            let settled = false;

            const cleanup = (): void => {
                clearTimeout(timer);
                socket.removeAllListeners();
                socket.destroy();
            };
            const fail = (err: Error): void => {
                if (settled) {
                    return;
                }
                settled = true;
                cleanup();
                reject(err);
            };
            const succeed = (ret: number, body: Buffer): void => {
                if (settled) {
                    return;
                }
                settled = true;
                cleanup();
                resolve({ ret, body });
            };

            const timer = setTimeout(() => {
                fail(
                    new CtrlCmdTimeoutError(
                        `CtrlCmd タイムアウト (${timeoutMs}ms): ${this.endpoint.host}:${this.endpoint.port}`,
                    ),
                );
            }, timeoutMs);

            socket.on('connect', () => {
                socket.write(request);
            });
            socket.on('error', (err: Error) => {
                fail(err);
            });
            socket.on('close', () => {
                if (!settled) {
                    fail(new CtrlCmdError('CtrlCmd 応答受信前に接続が閉じられた'));
                }
            });
            socket.on('data', (chunk: Buffer) => {
                if (settled) {
                    return;
                }
                chunks.push(chunk);
                received += chunk.length;
                if (received > 8 + EDCB_CTRL_CMD_MAX_RESPONSE_BYTES) {
                    fail(
                        new CtrlCmdError(`CtrlCmd 応答が大きすぎる (上限 ${EDCB_CTRL_CMD_MAX_RESPONSE_BYTES} バイト)`),
                    );
                    return;
                }
                if (header === null) {
                    if (received < 8) {
                        return;
                    }
                    const head = Buffer.concat(chunks).subarray(0, 8);
                    const ret = head.readIntLE(0, 4);
                    const size = head.readIntLE(4, 4);
                    if (size < 0 || size > EDCB_CTRL_CMD_MAX_RESPONSE_BYTES) {
                        fail(
                            new CtrlCmdError(
                                `CtrlCmd 応答サイズ ${size} が上限 ${EDCB_CTRL_CMD_MAX_RESPONSE_BYTES} を超える`,
                            ),
                        );
                        return;
                    }
                    header = { ret, size };
                }
                if (received >= 8 + header.size) {
                    const all = Buffer.concat(chunks);
                    succeed(header.ret, Buffer.from(all.subarray(8, 8 + header.size)));
                }
            });
        });
    }

    /**
     * ret が成功か確認し、でなければ例外を投げる
     * @param cmd: number
     * @param ret: number
     * @throws CtrlCmdError
     */
    private assertSuccess(cmd: number, ret: number): void {
        if (ret !== EDCB_CTRL_CMD_SUCCESS) {
            throw new CtrlCmdError(`CtrlCmd コマンド ${cmd} が失敗 (ret=${ret})`);
        }
    }

    /**
     * 予約一覧を取得する (参照: sendEnumReserve)
     * @return Promise<EdcbReserveData[]>
     */
    public async enumReserve(): Promise<EdcbReserveData[]> {
        const { ret, body } = await this.sendAndReceive(this.buildRequest(CMD_EPG_SRV_ENUM_RESERVE2, true));
        this.assertSuccess(CMD_EPG_SRV_ENUM_RESERVE2, ret);
        const r = new CtrlCmdReader(body);
        const ver = r.readUshort();
        if (ver < EDCB_CTRL_CMD_VER) {
            throw new CtrlCmdError(`CtrlCmd EnumReserve の応答版 ${ver} が ${EDCB_CTRL_CMD_VER} 未満`);
        }
        return r.readVector(readReserveData);
    }

    /**
     * 録画済み情報の一覧を取得する (参照: sendEnumRecInfoBasic)。programInfo と errInfo は含まれない。読み取り専用
     * @return Promise<EdcbRecFileInfo[]>
     */
    public async enumRecInfoBasic(): Promise<EdcbRecFileInfo[]> {
        const { ret, body } = await this.sendAndReceive(this.buildRequest(CMD_EPG_SRV_ENUM_RECINFO_BASIC2, true));
        this.assertSuccess(CMD_EPG_SRV_ENUM_RECINFO_BASIC2, ret);
        const r = new CtrlCmdReader(body);
        const ver = r.readUshort();
        if (ver < EDCB_CTRL_CMD_VER) {
            throw new CtrlCmdError(`CtrlCmd EnumRecInfoBasic の応答版 ${ver} が ${EDCB_CTRL_CMD_VER} 未満`);
        }
        return r.readVector(readRecFileInfo);
    }

    /**
     * 録画済み情報を 1 件取得する (参照: sendGetRecInfo)。番組情報とエラー情報 (errInfo) を含む。読み取り専用
     * @param id: number
     * @return Promise<EdcbRecFileInfo>
     */
    public async getRecInfo(id: number): Promise<EdcbRecFileInfo> {
        const { ret, body } = await this.sendAndReceive(
            this.buildRequest(CMD_EPG_SRV_GET_RECINFO2, true, w => {
                w.writeInt(id);
            }),
        );
        this.assertSuccess(CMD_EPG_SRV_GET_RECINFO2, ret);
        const r = new CtrlCmdReader(body);
        const ver = r.readUshort();
        if (ver < EDCB_CTRL_CMD_VER) {
            throw new CtrlCmdError(`CtrlCmd GetRecInfo の応答版 ${ver} が ${EDCB_CTRL_CMD_VER} 未満`);
        }
        return readRecFileInfo(r);
    }

    /**
     * 自動予約 (EPG 自動予約) の一覧を取得する (参照: sendEnumAutoAdd)。読み取り専用
     * @return Promise<EdcbAutoAddData[]>
     */
    public async enumAutoAdd(): Promise<EdcbAutoAddData[]> {
        const { ret, body } = await this.sendAndReceive(this.buildRequest(CMD_EPG_SRV_ENUM_AUTO_ADD2, true));
        this.assertSuccess(CMD_EPG_SRV_ENUM_AUTO_ADD2, ret);
        const r = new CtrlCmdReader(body);
        const ver = r.readUshort();
        if (ver < EDCB_CTRL_CMD_VER) {
            throw new CtrlCmdError(`CtrlCmd EnumAutoAdd の応答版 ${ver} が ${EDCB_CTRL_CMD_VER} 未満`);
        }
        return r.readVector(readAutoAddData);
    }

    /**
     * 検索条件で番組情報を検索する (参照: sendSearchPg)。EDCB の自動予約が実際に選ぶ番組を知るのに使う。読み取り専用。
     * 検索条件は録画済み確認 (chk_rec_end) を含まない形で送る
     * @param spec: EdcbAutoAddKeySpec
     * @return Promise<EdcbEventInfo[]>
     */
    public async searchPg(spec: EdcbAutoAddKeySpec): Promise<EdcbEventInfo[]> {
        const { ret, body } = await this.sendAndReceive(
            this.buildRequest(CMD_EPG_SRV_SEARCH_PG, false, w => {
                w.writeVector(
                    (w2, key: EdcbAutoAddKeySpec) => {
                        const pos = w2.reserveLengthPlaceholder();
                        w2.writeString(buildAutoAddRawAndKey(key));
                        w2.writeRaw(buildAutoAddKeyRest(key, false));
                        w2.patchLength(pos, w2.length - pos);
                    },
                    [spec],
                );
            }),
        );
        this.assertSuccess(CMD_EPG_SRV_SEARCH_PG, ret);
        return new CtrlCmdReader(body).readVector(readEventInfo);
    }

    /**
     * 自動予約を追加する (参照: sendAddAutoAdd)。dataId は EDCB が採番するので 0 を渡す
     * @param list: EdcbAutoAddData[]
     */
    public async addAutoAdd(list: EdcbAutoAddData[]): Promise<void> {
        const { ret } = await this.sendAndReceive(
            this.buildRequest(CMD_EPG_SRV_ADD_AUTO_ADD2, true, w => {
                w.writeVector(writeAutoAddData, list);
            }),
        );
        this.assertSuccess(CMD_EPG_SRV_ADD_AUTO_ADD2, ret);
    }

    /**
     * 自動予約を変更する (参照: sendChgAutoAdd)。読んだ構造をそのまま使い、変えた項目だけ書き換えたものを渡す
     * @param list: EdcbAutoAddData[]
     */
    public async chgAutoAdd(list: EdcbAutoAddData[]): Promise<void> {
        const { ret } = await this.sendAndReceive(
            this.buildRequest(CMD_EPG_SRV_CHG_AUTO_ADD2, true, w => {
                w.writeVector(writeAutoAddData, list);
            }),
        );
        this.assertSuccess(CMD_EPG_SRV_CHG_AUTO_ADD2, ret);
    }

    /**
     * 自動予約を削除する (参照: sendDelAutoAdd)
     * @param ids: number[] 自動予約の ID
     */
    public async delAutoAdd(ids: number[]): Promise<void> {
        const { ret } = await this.sendAndReceive(
            this.buildRequest(CMD_EPG_SRV_DEL_AUTO_ADD, false, w => {
                w.writeVector((w2, id) => w2.writeInt(id), ids);
            }),
        );
        this.assertSuccess(CMD_EPG_SRV_DEL_AUTO_ADD, ret);
    }

    /**
     * 録画済み情報の保護を変更する (参照: sendChgProtectRecInfo)。getRecInfo で取った情報の protectFlag を変えて渡す
     * @param list: EdcbRecFileInfo[]
     */
    public async chgProtectRecInfo(list: EdcbRecFileInfo[]): Promise<void> {
        const { ret } = await this.sendAndReceive(
            this.buildRequest(CMD_EPG_SRV_CHG_PROTECT_RECINFO2, true, w => {
                w.writeVector((w2, v) => writeRecFileInfo(w2, v, true), list);
            }),
        );
        this.assertSuccess(CMD_EPG_SRV_CHG_PROTECT_RECINFO2, ret);
    }

    /**
     * 録画済み情報 (一覧の項目) を削除する (参照: sendDelRecInfo)。録画ファイルは削除しない (EDCB が持つ一覧から外すだけ)
     * @param ids: number[] 録画済み情報の ID
     */
    public async delRecInfo(ids: number[]): Promise<void> {
        const { ret } = await this.sendAndReceive(
            this.buildRequest(CMD_EPG_SRV_DEL_RECINFO, false, w => {
                w.writeVector((w2, id) => w2.writeInt(id), ids);
            }),
        );
        this.assertSuccess(CMD_EPG_SRV_DEL_RECINFO, ret);
    }

    /**
     * EPG 取得の開始を要求する (参照: sendEpgCapNow)
     */
    public async epgCapNow(): Promise<void> {
        const { ret } = await this.sendAndReceive(this.buildRequest(CMD_EPG_SRV_EPG_CAP_NOW, false));
        this.assertSuccess(CMD_EPG_SRV_EPG_CAP_NOW, ret);
    }

    /**
     * 自動予約 (プログラム) の一覧を取得する (参照: sendEnumManualAdd)。読み取り専用
     * @return Promise<EdcbManualAutoAddData[]>
     */
    public async enumManualAdd(): Promise<EdcbManualAutoAddData[]> {
        const { ret, body } = await this.sendAndReceive(this.buildRequest(CMD_EPG_SRV_ENUM_MANU_ADD2, true));
        this.assertSuccess(CMD_EPG_SRV_ENUM_MANU_ADD2, ret);
        const r = new CtrlCmdReader(body);
        const ver = r.readUshort();
        if (ver < EDCB_CTRL_CMD_VER) {
            throw new CtrlCmdError(`CtrlCmd EnumManualAdd の応答版 ${ver} が ${EDCB_CTRL_CMD_VER} 未満`);
        }
        return r.readVector(readManualAutoAddData);
    }

    /**
     * 起動中のチューナー (録画・EPG 取得中の子プロセス) の状態一覧を取得する (参照: sendEnumTunerProcess)。読み取り専用
     * @return Promise<EdcbTunerProcessStatusInfo[]>
     */
    public async enumTunerProcess(): Promise<EdcbTunerProcessStatusInfo[]> {
        const { ret, body } = await this.sendAndReceive(this.buildRequest(CMD_EPG_SRV_ENUM_TUNER_PROCESS, false));
        this.assertSuccess(CMD_EPG_SRV_ENUM_TUNER_PROCESS, ret);
        return new CtrlCmdReader(body).readVector(readTunerProcessStatusInfo);
    }

    /**
     * チューナーごとの予約の割り当て一覧を取得する (参照: sendEnumTunerReserve)。読み取り専用
     * @return Promise<EdcbTunerReserveInfo[]>
     */
    public async enumTunerReserve(): Promise<EdcbTunerReserveInfo[]> {
        const { ret, body } = await this.sendAndReceive(this.buildRequest(CMD_EPG_SRV_ENUM_TUNER_RESERVE, false));
        this.assertSuccess(CMD_EPG_SRV_ENUM_TUNER_RESERVE, ret);
        return new CtrlCmdReader(body).readVector(readTunerReserveInfo);
    }

    /**
     * target_count より大きいカウントの通知を待って返す (参照: sendGetNotifySrvInfo / CMD_EPG_SRV_GET_STATUS_NOTIFY2)。
     * TCP/IP ではロングポーリングで、通知が来るまで応答を保留する。timeoutMs までに来なければ null
     * (変更なし)。target_count が 0 なら現在の通知を即座に返す。読み取り専用
     * @param targetCount: number
     * @param timeoutMs: number 待つ最大時間 (ms)
     * @return Promise<EdcbNotifySrvInfo | null>
     */
    public async getNotifySrvInfo(targetCount: number, timeoutMs: number): Promise<EdcbNotifySrvInfo | null> {
        let result: { ret: number; body: Buffer };
        try {
            result = await this.sendAndReceive(
                this.buildRequest(CMD_EPG_SRV_GET_STATUS_NOTIFY2, true, w => {
                    w.writeUint(targetCount);
                }),
                timeoutMs,
            );
        } catch (err: unknown) {
            if (err instanceof CtrlCmdTimeoutError) {
                return null;
            }
            throw err;
        }
        this.assertSuccess(CMD_EPG_SRV_GET_STATUS_NOTIFY2, result.ret);
        const r = new CtrlCmdReader(result.body);
        const ver = r.readUshort();
        if (ver < EDCB_CTRL_CMD_VER) {
            throw new CtrlCmdError(`CtrlCmd GetNotifySrvInfo の応答版 ${ver} が ${EDCB_CTRL_CMD_VER} 未満`);
        }
        return readNotifySrvInfo(r);
    }

    /**
     * 予約を追加する (参照: sendAddReserve)
     * @param list: EdcbReserveData[]
     */
    public async addReserve(list: EdcbReserveData[]): Promise<void> {
        const { ret } = await this.sendAndReceive(
            this.buildRequest(CMD_EPG_SRV_ADD_RESERVE2, true, w => {
                w.writeVector(writeReserveData, list);
            }),
        );
        this.assertSuccess(CMD_EPG_SRV_ADD_RESERVE2, ret);
    }

    /**
     * 予約を変更する (参照: sendChgReserve)
     * @param list: EdcbReserveData[]
     */
    public async chgReserve(list: EdcbReserveData[]): Promise<void> {
        const { ret } = await this.sendAndReceive(
            this.buildRequest(CMD_EPG_SRV_CHG_RESERVE2, true, w => {
                w.writeVector(writeReserveData, list);
            }),
        );
        this.assertSuccess(CMD_EPG_SRV_CHG_RESERVE2, ret);
    }

    /**
     * 予約を削除する (参照: sendDelReserve)
     * @param ids: number[]
     */
    public async delReserve(ids: number[]): Promise<void> {
        const { ret } = await this.sendAndReceive(
            this.buildRequest(CMD_EPG_SRV_DEL_RESERVE, false, w => {
                w.writeVector((w2, id) => {
                    w2.writeInt(id);
                }, ids);
            }),
        );
        this.assertSuccess(CMD_EPG_SRV_DEL_RESERVE, ret);
    }

    /**
     * サービス一覧を取得する (参照: sendEnumService)
     * @return Promise<EdcbServiceInfo[]>
     */
    public async enumService(): Promise<EdcbServiceInfo[]> {
        const { ret, body } = await this.sendAndReceive(this.buildRequest(CMD_EPG_SRV_ENUM_SERVICE, false));
        this.assertSuccess(CMD_EPG_SRV_ENUM_SERVICE, ret);
        const r = new CtrlCmdReader(body);
        return r.readVector(readServiceInfo);
    }

    /**
     * サービス指定と時間指定で番組情報一覧を取得する (参照: sendEnumPgInfoEx)
     * @param serviceTimeList: bigint[]
     * @return Promise<EdcbServiceEventInfo[]>
     */
    public async enumPgInfoEx(serviceTimeList: bigint[]): Promise<EdcbServiceEventInfo[]> {
        const { ret, body } = await this.sendAndReceive(
            this.buildRequest(CMD_EPG_SRV_ENUM_PG_INFO_EX, false, w => {
                w.writeVector((w2, v) => {
                    w2.writeLong(v);
                }, serviceTimeList);
            }),
        );
        this.assertSuccess(CMD_EPG_SRV_ENUM_PG_INFO_EX, ret);
        const r = new CtrlCmdReader(body);
        return r.readVector(readServiceEventInfo);
    }
}
