// KonomiTV (MIT, Copyright (c) 2021-2026 tsukumi) の CtrlCmdUtil を移植した
// EDCB (EpgTimerSrv) CtrlCmd バイナリプロトコルクライアントのインターフェース。

import {
    EdcbAutoAddData,
    EdcbAutoAddKeySpec,
    EdcbEventInfo,
    EdcbManualAutoAddData,
    EdcbRecFileInfo,
    EdcbNotifySrvInfo,
    EdcbTunerProcessStatusInfo,
    EdcbTunerReserveInfo,
    EdcbReserveData,
    EdcbServiceEventInfo,
    EdcbServiceInfo,
} from './CtrlCmdStructs';

export default interface ICtrlCmdClient {
    /**
     * 予約一覧を取得する (参照: sendEnumReserve / CMD_EPG_SRV_ENUM_RESERVE2)
     * @return Promise<EdcbReserveData[]>
     */
    enumReserve(): Promise<EdcbReserveData[]>;
    /**
     * 予約を追加する (参照: sendAddReserve / CMD_EPG_SRV_ADD_RESERVE2)
     * @param list: EdcbReserveData[]
     */
    addReserve(list: EdcbReserveData[]): Promise<void>;
    /**
     * 予約を変更する (参照: sendChgReserve / CMD_EPG_SRV_CHG_RESERVE2)
     * @param list: EdcbReserveData[]
     */
    chgReserve(list: EdcbReserveData[]): Promise<void>;
    /**
     * 予約を削除する (参照: sendDelReserve / CMD_EPG_SRV_DEL_RESERVE)
     * @param ids: number[] 予約 ID
     */
    delReserve(ids: number[]): Promise<void>;
    /**
     * サービス一覧を取得する (参照: sendEnumService / CMD_EPG_SRV_ENUM_SERVICE)
     * @return Promise<EdcbServiceInfo[]>
     */
    enumService(): Promise<EdcbServiceInfo[]>;
    /**
     * サービス指定と時間指定で番組情報一覧を取得する
     * (参照: sendEnumPgInfoEx / CMD_EPG_SRV_ENUM_PG_INFO_EX)。
     * 引数は [サービス ID のマスク, サービス ID, 開始 FILETIME, 終了 FILETIME, ...]
     * の形式の int64 リスト (サービス ID は onid << 32 | tsid << 16 | sid)。
     * @param serviceTimeList: bigint[]
     * @return Promise<EdcbServiceEventInfo[]>
     */
    enumPgInfoEx(serviceTimeList: bigint[]): Promise<EdcbServiceEventInfo[]>;
    /**
     * 録画済み情報の一覧 (参照: sendEnumRecInfoBasic)。programInfo と errInfo は含まれない。読み取り専用
     * @return Promise<EdcbRecFileInfo[]>
     */
    enumRecInfoBasic(): Promise<EdcbRecFileInfo[]>;
    /**
     * 録画済み情報を 1 件 (参照: sendGetRecInfo)。番組情報とエラー情報を含む。読み取り専用
     * @param id: number
     * @return Promise<EdcbRecFileInfo>
     */
    getRecInfo(id: number): Promise<EdcbRecFileInfo>;
    /**
     * 自動予約 (EPG 自動予約) の一覧 (参照: sendEnumAutoAdd)。読み取り専用
     * @return Promise<EdcbAutoAddData[]>
     */
    enumAutoAdd(): Promise<EdcbAutoAddData[]>;
    /**
     * 検索条件で番組情報を検索する (参照: sendSearchPg / CMD_EPG_SRV_SEARCH_PG)。読み取り専用
     * @param spec: EdcbAutoAddKeySpec
     */
    searchPg(spec: EdcbAutoAddKeySpec): Promise<EdcbEventInfo[]>;
    /**
     * 自動予約を追加する (参照: sendAddAutoAdd / CMD_EPG_SRV_ADD_AUTO_ADD2)。dataId は EDCB が採番する (0 を渡す)
     * @param list: EdcbAutoAddData[]
     */
    addAutoAdd(list: EdcbAutoAddData[]): Promise<void>;
    /**
     * 自動予約を変更する (参照: sendChgAutoAdd / CMD_EPG_SRV_CHG_AUTO_ADD2)。読んだ構造の生の値をそのまま書き戻す
     * @param list: EdcbAutoAddData[]
     */
    chgAutoAdd(list: EdcbAutoAddData[]): Promise<void>;
    /**
     * 自動予約を削除する (参照: sendDelAutoAdd / CMD_EPG_SRV_DEL_AUTO_ADD)
     * @param ids: number[]
     */
    delAutoAdd(ids: number[]): Promise<void>;
    /**
     * 録画済み情報の保護を変更する (参照: sendChgProtectRecInfo / CMD_EPG_SRV_CHG_PROTECT_RECINFO2)
     * @param list: EdcbRecFileInfo[]
     */
    chgProtectRecInfo(list: EdcbRecFileInfo[]): Promise<void>;
    /**
     * 録画済み情報 (一覧の項目) を削除する (参照: sendDelRecInfo / CMD_EPG_SRV_DEL_RECINFO)。録画ファイルは削除しない
     * @param ids: number[]
     */
    delRecInfo(ids: number[]): Promise<void>;
    /**
     * EPG 取得の開始を要求する (参照: sendEpgCapNow / CMD_EPG_SRV_EPG_CAP_NOW)
     */
    epgCapNow(): Promise<void>;
    /**
     * 自動予約 (プログラム) の一覧 (参照: sendEnumManualAdd)。読み取り専用
     * @return Promise<EdcbManualAutoAddData[]>
     */
    enumManualAdd(): Promise<EdcbManualAutoAddData[]>;
    /**
     * 起動中のチューナー (録画・EPG 取得中の子プロセス) の状態一覧 (参照: sendEnumTunerProcess)。読み取り専用
     * @return Promise<EdcbTunerProcessStatusInfo[]>
     */
    enumTunerProcess(): Promise<EdcbTunerProcessStatusInfo[]>;
    /**
     * チューナーごとの予約の割り当て一覧 (参照: sendEnumTunerReserve)。読み取り専用
     * @return Promise<EdcbTunerReserveInfo[]>
     */
    enumTunerReserve(): Promise<EdcbTunerReserveInfo[]>;
    /**
     * target_count より大きいカウントの通知を待って返す (参照: sendGetNotifySrvInfo / CMD_EPG_SRV_GET_STATUS_NOTIFY2)。
     * ロングポーリング。timeoutMs までに通知が来なければ null。target_count が 0 なら現在の通知を即座に返す。読み取り専用
     * @param targetCount: number
     * @param timeoutMs: number
     * @return Promise<EdcbNotifySrvInfo | null>
     */
    getNotifySrvInfo(targetCount: number, timeoutMs: number): Promise<EdcbNotifySrvInfo | null>;
}
