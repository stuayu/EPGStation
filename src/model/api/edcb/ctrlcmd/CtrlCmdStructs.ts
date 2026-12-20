// KonomiTV (MIT, Copyright (c) 2021-2026 tsukumi) の CtrlCmdUtil を移植した
// EDCB (EpgTimerSrv) CtrlCmd バイナリプロトコルの構造体定義。
// 参照: ref/CtrlCmdUtil.py の __writeReserveData/__readReserveData 等と
// ref/__init__.py の型定義。フィールドの順序・型・サイズは参照実装と一致させる。
//
// 参照の書き側は一部のフィールド (reserve_id 後の byte、overlap_mode 後の文字列、
// 末尾の int、マージンの有無フラグ等) を 0/空で捨てるため、ここでは読んだ値を
// raw 値として保持し、書き戻すと元のバイト列と完全一致するようにする。
// 構造体末尾の未知のバイト (将来のバージョンで増える場合) も同様に保持する。

import { CtrlCmdReader, CtrlCmdWriter } from './CtrlCmdCodec';

/** 録画フォルダ情報 (参照: RecFileSetInfo) */
export interface EdcbRecFileSetInfo {
    recFolder: string;
    writePlugIn: string;
    recNamePlugIn: string;
    /** 参照の書き側は空文字を書く 4 番目の文字列。ラウンドトリップのため保持する */
    rawUnusedString: string;
    /** 構造体末尾の未知のバイト。ラウンドトリップのため保持する */
    rawTrailingBytes: Buffer;
}

/** 録画設定 (参照: RecSettingData) */
export interface EdcbRecSettingData {
    recMode: number;
    priority: number;
    tuijyuuFlag: boolean;
    serviceMode: number;
    pittariFlag: boolean;
    batFilePath: string;
    recFolderList: EdcbRecFileSetInfo[];
    suspendMode: number;
    rebootFlag: boolean;
    /** マージンの有無フラグ。参照の書き側は値の存在から導くが、ここでは生値を保持する */
    useMarginFlag: boolean;
    /** マージン開始秒。フラグが 0 のときも値を保持する */
    startMargin: number;
    /** マージン終了秒。フラグが 0 のときも値を保持する */
    endMargin: number;
    continueRecFlag: boolean;
    partialRecFlag: number;
    tunerId: number;
    partialRecFolder: EdcbRecFileSetInfo[];
    /** 構造体末尾の未知のバイト。ラウンドトリップのため保持する */
    rawTrailingBytes: Buffer;
}

/** 予約情報 (参照: ReserveData) */
export interface EdcbReserveData {
    title: string;
    /** 開始時刻 (UnixtimeMS)。参照の UNIX_EPOCH 既定は 0 */
    startTime: number;
    durationSecond: number;
    stationName: string;
    onid: number;
    tsid: number;
    sid: number;
    eid: number;
    comment: string;
    reserveId: number;
    overlapMode: number;
    /** EPG の開始時刻 (UnixtimeMS) */
    startTimeEpg: number;
    recSetting: EdcbRecSettingData;
    /** 録画予定ファイル名 */
    recFileNameList: string[];
    /** reserve_id の後のバイト。参照の書き側は 0 を書くが、ここでは生値を保持する */
    rawByteAfterReserveId: number;
    /** overlap_mode の後の文字列。参照の書き側は空を書くが、ここでは生値を保持する */
    rawStringAfterOverlapMode: string;
    /** rec_setting の後の int。参照の書き側は 0 を書くが、ここでは生値を保持する */
    rawIntAfterRecSetting: number;
    /** 構造体末尾の int。参照の書き側は 0 を書くが、ここでは生値を保持する */
    rawTrailingInt: number;
    /** 構造体末尾の未知のバイト。ラウンドトリップのため保持する */
    rawTrailingBytes: Buffer;
}

/** サービス情報 (参照: ServiceInfo) */
export interface EdcbServiceInfo {
    onid: number;
    tsid: number;
    sid: number;
    serviceType: number;
    partialReceptionFlag: number;
    serviceProviderName: string;
    serviceName: string;
    networkName: string;
    tsName: string;
    remoteControlKeyId: number;
}

/**
 * イベント情報 (参照: EventInfo)。
 * 必要な先頭部分 (識別子・開始時刻・番組長・短情報内の番組名) だけを読み、
 * 残りは構造体のサイズで読み飛ばす。
 */
export interface EdcbEventInfo {
    onid: number;
    tsid: number;
    sid: number;
    eid: number;
    /** 開始時刻の有無フラグ */
    hasStartTime: boolean;
    /** 開始時刻 (UnixtimeMS)。フラグが 0 のときは参照と同じく UNIX エポック */
    startTime: number;
    /** 番組長の有無フラグ */
    hasDuration: boolean;
    /** 番組長 (秒)。フラグが 0 のときは 0 */
    durationSec: number;
    /** 短情報 (short_info) の番組名。存在しないときは null */
    shortEventName: string | null;
}

/** サービスとそのイベント一覧 (参照: ServiceEventInfo) */
export interface EdcbServiceEventInfo {
    serviceInfo: EdcbServiceInfo;
    eventList: EdcbEventInfo[];
}

/**
 * 録画フォルダ情報を読む (参照: __readRecFileSetInfo)
 * @param r: CtrlCmdReader
 * @return EdcbRecFileSetInfo
 */
export const readRecFileSetInfo = (r: CtrlCmdReader): EdcbRecFileSetInfo => {
    const structEnd = r.readStructIntro();
    r.pushLimit(structEnd);
    const recFolder = r.readString();
    const writePlugIn = r.readString();
    const recNamePlugIn = r.readString();
    const rawUnusedString = r.readString();
    const rawTrailingBytes = r.readRaw(structEnd - r.position);
    r.skipTo(structEnd);
    r.popLimit();
    return { recFolder, writePlugIn, recNamePlugIn, rawUnusedString, rawTrailingBytes };
};

/**
 * 録画フォルダ情報を書く (参照: __writeRecFileSetInfo)
 * @param w: CtrlCmdWriter
 * @param v: EdcbRecFileSetInfo
 */
export const writeRecFileSetInfo = (w: CtrlCmdWriter, v: EdcbRecFileSetInfo): void => {
    const pos = w.reserveLengthPlaceholder();
    w.writeString(v.recFolder);
    w.writeString(v.writePlugIn);
    w.writeString(v.recNamePlugIn);
    w.writeString(v.rawUnusedString);
    w.writeRaw(v.rawTrailingBytes);
    w.patchLength(pos, w.length - pos);
};

/**
 * 録画設定を読む (参照: __readRecSettingData)。
 * マージンの有無フラグと値はフラグが 0 のときも保持する。
 * @param r: CtrlCmdReader
 * @return EdcbRecSettingData
 */
export const readRecSettingData = (r: CtrlCmdReader): EdcbRecSettingData => {
    const structEnd = r.readStructIntro();
    r.pushLimit(structEnd);
    const recMode = r.readByte();
    const priority = r.readByte();
    const tuijyuuFlag = r.readByte() !== 0;
    const serviceMode = r.readUint();
    const pittariFlag = r.readByte() !== 0;
    const batFilePath = r.readString();
    const recFolderList = r.readVector(readRecFileSetInfo);
    const suspendMode = r.readByte();
    const rebootFlag = r.readByte() !== 0;
    const useMarginFlag = r.readByte() !== 0;
    const startMargin = r.readInt();
    const endMargin = r.readInt();
    const continueRecFlag = r.readByte() !== 0;
    const partialRecFlag = r.readByte();
    const tunerId = r.readUint();
    const partialRecFolder = r.readVector(readRecFileSetInfo);
    const rawTrailingBytes = r.readRaw(structEnd - r.position);
    r.skipTo(structEnd);
    r.popLimit();
    return {
        recMode,
        priority,
        tuijyuuFlag,
        serviceMode,
        pittariFlag,
        batFilePath,
        recFolderList,
        suspendMode,
        rebootFlag,
        useMarginFlag,
        startMargin,
        endMargin,
        continueRecFlag,
        partialRecFlag,
        tunerId,
        partialRecFolder,
        rawTrailingBytes,
    };
};

/**
 * 録画設定を書く (参照: __writeRecSettingData)。保持した生値をそのまま書き戻す。
 * @param w: CtrlCmdWriter
 * @param v: EdcbRecSettingData
 */
export const writeRecSettingData = (w: CtrlCmdWriter, v: EdcbRecSettingData): void => {
    const pos = w.reserveLengthPlaceholder();
    w.writeByte(v.recMode);
    w.writeByte(v.priority);
    w.writeByte(v.tuijyuuFlag ? 1 : 0);
    w.writeUint(v.serviceMode);
    w.writeByte(v.pittariFlag ? 1 : 0);
    w.writeString(v.batFilePath);
    w.writeVector(writeRecFileSetInfo, v.recFolderList);
    w.writeByte(v.suspendMode);
    w.writeByte(v.rebootFlag ? 1 : 0);
    w.writeByte(v.useMarginFlag ? 1 : 0);
    w.writeInt(v.startMargin);
    w.writeInt(v.endMargin);
    w.writeByte(v.continueRecFlag ? 1 : 0);
    w.writeByte(v.partialRecFlag);
    w.writeUint(v.tunerId);
    w.writeVector(writeRecFileSetInfo, v.partialRecFolder);
    w.writeRaw(v.rawTrailingBytes);
    w.patchLength(pos, w.length - pos);
};

/**
 * 予約情報を読む (参照: __readReserveData)。参照の書き側が捨てる値も保持する。
 * @param r: CtrlCmdReader
 * @return EdcbReserveData
 */
export const readReserveData = (r: CtrlCmdReader): EdcbReserveData => {
    const structEnd = r.readStructIntro();
    r.pushLimit(structEnd);
    const title = r.readString();
    const startTime = r.readSystemTime();
    const durationSecond = r.readUint();
    const stationName = r.readString();
    const onid = r.readUshort();
    const tsid = r.readUshort();
    const sid = r.readUshort();
    const eid = r.readUshort();
    const comment = r.readString();
    const reserveId = r.readInt();
    const rawByteAfterReserveId = r.readByte();
    const overlapMode = r.readByte();
    const rawStringAfterOverlapMode = r.readString();
    const startTimeEpg = r.readSystemTime();
    const recSetting = readRecSettingData(r);
    const rawIntAfterRecSetting = r.readInt();
    const recFileNameList = r.readVector(r2 => r2.readString());
    const rawTrailingInt = r.readInt();
    const rawTrailingBytes = r.readRaw(structEnd - r.position);
    r.skipTo(structEnd);
    r.popLimit();
    return {
        title,
        startTime,
        durationSecond,
        stationName,
        onid,
        tsid,
        sid,
        eid,
        comment,
        reserveId,
        overlapMode,
        startTimeEpg,
        recSetting,
        recFileNameList,
        rawByteAfterReserveId,
        rawStringAfterOverlapMode,
        rawIntAfterRecSetting,
        rawTrailingInt,
        rawTrailingBytes,
    };
};

/**
 * 予約情報を書く (参照: __writeReserveData)。保持した生値をそのまま書き戻す。
 * @param w: CtrlCmdWriter
 * @param v: EdcbReserveData
 */
export const writeReserveData = (w: CtrlCmdWriter, v: EdcbReserveData): void => {
    const pos = w.reserveLengthPlaceholder();
    w.writeString(v.title);
    w.writeSystemTime(v.startTime);
    w.writeUint(v.durationSecond);
    w.writeString(v.stationName);
    w.writeUshort(v.onid);
    w.writeUshort(v.tsid);
    w.writeUshort(v.sid);
    w.writeUshort(v.eid);
    w.writeString(v.comment);
    w.writeInt(v.reserveId);
    w.writeByte(v.rawByteAfterReserveId);
    w.writeByte(v.overlapMode);
    w.writeString(v.rawStringAfterOverlapMode);
    w.writeSystemTime(v.startTimeEpg);
    writeRecSettingData(w, v.recSetting);
    w.writeInt(v.rawIntAfterRecSetting);
    w.writeVector((w2, s) => w2.writeString(s), v.recFileNameList);
    w.writeInt(v.rawTrailingInt);
    w.writeRaw(v.rawTrailingBytes);
    w.patchLength(pos, w.length - pos);
};

/**
 * サービス情報を読む (参照: __readServiceInfo)
 * @param r: CtrlCmdReader
 * @return EdcbServiceInfo
 */
export const readServiceInfo = (r: CtrlCmdReader): EdcbServiceInfo => {
    const structEnd = r.readStructIntro();
    r.pushLimit(structEnd);
    const onid = r.readUshort();
    const tsid = r.readUshort();
    const sid = r.readUshort();
    const serviceType = r.readByte();
    const partialReceptionFlag = r.readByte();
    const serviceProviderName = r.readString();
    const serviceName = r.readString();
    const networkName = r.readString();
    const tsName = r.readString();
    const remoteControlKeyId = r.readByte();
    r.skipTo(structEnd);
    r.popLimit();
    return {
        onid,
        tsid,
        sid,
        serviceType,
        partialReceptionFlag,
        serviceProviderName,
        serviceName,
        networkName,
        tsName,
        remoteControlKeyId,
    };
};

/**
 * イベント情報を読む (参照: __readEventInfo)。
 * 先頭部分 (識別子・開始時刻・番組長) と短情報の番組名だけを読み、
 * 残りの省略可能な部分構造体と末尾は構造体のサイズで読み飛ばす。
 * @param r: CtrlCmdReader
 * @return EdcbEventInfo
 */
export const readEventInfo = (r: CtrlCmdReader): EdcbEventInfo => {
    const structEnd = r.readStructIntro();
    r.pushLimit(structEnd);
    const onid = r.readUshort();
    const tsid = r.readUshort();
    const sid = r.readUshort();
    const eid = r.readUshort();
    const startTimeFlag = r.readByte();
    const startTime = r.readSystemTime();
    const durationFlag = r.readByte();
    const durationSec = r.readInt();

    // 省略可能な部分構造体の順: short_info, ext_info, content_info,
    // component_info, audio_info, event_group_info, event_relay_info。
    // 前置が 4 なら存在しない。それ以外は前置を読み直して構造体サイズで読み飛ばす。
    // short_info (先頭) だけは番組名を読む
    let shortEventName: string | null = null;
    for (let i = 0; i < 7; i++) {
        const intro = r.readInt();
        if (intro === 4) {
            continue;
        }
        r.rewind(4);
        const subEnd = r.readStructIntro();
        if (i === 0) {
            r.pushLimit(subEnd);
            shortEventName = r.readString();
            r.skipTo(subEnd);
            r.popLimit();
        } else {
            r.skipTo(subEnd);
        }
    }
    // 残りの自由 CA フラグなどは構造体末尾まで読み飛ばす
    r.skipTo(structEnd);
    r.popLimit();
    return {
        onid,
        tsid,
        sid,
        eid,
        hasStartTime: startTimeFlag !== 0,
        startTime,
        hasDuration: durationFlag !== 0,
        durationSec,
        shortEventName,
    };
};

/**
 * サービスとそのイベント一覧を読む (参照: __readServiceEventInfo)
 * @param r: CtrlCmdReader
 * @return EdcbServiceEventInfo
 */
export const readServiceEventInfo = (r: CtrlCmdReader): EdcbServiceEventInfo => {
    const structEnd = r.readStructIntro();
    r.pushLimit(structEnd);
    const serviceInfo = readServiceInfo(r);
    const eventList = r.readVector(readEventInfo);
    r.skipTo(structEnd);
    r.popLimit();
    return { serviceInfo, eventList };
};

/** EDCB の通知の種類 (参照: NotifyUpdate)。予約情報の更新を見るのに使う */
export const EDCB_NOTIFY_UPDATE_RESERVE_INFO = 2;

/** EDCB の情報通知 (参照: NotifySrvInfo)。notifyId は通知の種類、count は通知の巡回カウンタ */
export interface EdcbNotifySrvInfo {
    notifyId: number;
    time: number;
    param1: number;
    param2: number;
    count: number;
    param4: string;
    param5: string;
    param6: string;
}

/**
 * 情報通知を読む (参照: __readNotifySrvInfo)
 * @param r: CtrlCmdReader
 * @return EdcbNotifySrvInfo
 */
export const readNotifySrvInfo = (r: CtrlCmdReader): EdcbNotifySrvInfo => {
    const structEnd = r.readStructIntro();
    r.pushLimit(structEnd);
    const notifyId = r.readUint();
    const time = r.readSystemTime();
    const param1 = r.readUint();
    const param2 = r.readUint();
    const count = r.readUint();
    const param4 = r.readString();
    const param5 = r.readString();
    const param6 = r.readString();
    r.skipTo(structEnd);
    r.popLimit();
    return { notifyId, time, param1, param2, count, param4, param5, param6 };
};

/** 起動中のチューナー (録画・EPG 取得をしている子プロセス) の状態 (参照: TunerProcessStatusInfo) */
export interface EdcbTunerProcessStatusInfo {
    tunerId: number;
    processId: number;
    /** ドロップの累計 */
    drop: bigint;
    /** スクランブルの累計 */
    scramble: bigint;
    /** 信号レベル (dB など。ドライバー依存) */
    signalLevel: number;
    space: number;
    ch: number;
    onid: number;
    tsid: number;
    /** 録画中か */
    recFlag: boolean;
    /** EPG 取得中か */
    epgCapFlag: boolean;
}

/**
 * 起動中のチューナーの状態を読む (参照: __readTunerProcessStatusInfo)。
 * 信号レベルは IEEE 754 の float32 をビットのまま uint で受けて戻す
 * @param r: CtrlCmdReader
 * @return EdcbTunerProcessStatusInfo
 */
export const readTunerProcessStatusInfo = (r: CtrlCmdReader): EdcbTunerProcessStatusInfo => {
    const structEnd = r.readStructIntro();
    r.pushLimit(structEnd);
    const tunerId = r.readUint();
    const processId = r.readInt();
    const drop = r.readLong();
    const scramble = r.readLong();
    const bits = Buffer.alloc(4);
    bits.writeUInt32LE(r.readUint(), 0);
    const signalLevel = bits.readFloatLE(0);
    const space = r.readInt();
    const ch = r.readInt();
    const onid = r.readInt();
    const tsid = r.readInt();
    const recFlag = r.readByte() !== 0;
    const epgCapFlag = r.readByte() !== 0;
    r.skipTo(structEnd); // extra_flags など以降は読み飛ばす
    r.popLimit();
    return { tunerId, processId, drop, scramble, signalLevel, space, ch, onid, tsid, recFlag, epgCapFlag };
};

/** チューナーごとの予約の割り当て (参照: TunerReserveInfo) */
export interface EdcbTunerReserveInfo {
    tunerId: number;
    tunerName: string;
    reserveIds: number[];
}

/**
 * チューナーごとの予約の割り当てを読む (参照: __readTunerReserveInfo)
 * @param r: CtrlCmdReader
 * @return EdcbTunerReserveInfo
 */
export const readTunerReserveInfo = (r: CtrlCmdReader): EdcbTunerReserveInfo => {
    const structEnd = r.readStructIntro();
    r.pushLimit(structEnd);
    const tunerId = r.readUint();
    const tunerName = r.readString();
    const reserveIds = r.readVector(rr => rr.readInt());
    r.skipTo(structEnd);
    r.popLimit();
    return { tunerId, tunerName, reserveIds };
};

/** 通知の種類 (録画済み情報・自動予約の更新)。キャッシュの破棄に使う */
export const EDCB_NOTIFY_UPDATE_REC_INFO = 3;
export const EDCB_NOTIFY_UPDATE_AUTOADD_EPG = 4;
export const EDCB_NOTIFY_UPDATE_AUTOADD_MANUAL = 5;

/** EDCB の録画済み情報 (参照: RecFileInfo)。一覧 (Basic) では programInfo と errInfo は空 */
export interface EdcbRecFileInfo {
    id: number;
    recFilePath: string;
    title: string;
    startTime: number;
    durationSec: number;
    serviceName: string;
    onid: number;
    tsid: number;
    sid: number;
    eid: number;
    drops: bigint;
    scrambles: bigint;
    recStatus: number;
    startTimeEpg: number;
    comment: string;
    programInfo: string;
    errInfo: string;
    protectFlag: boolean;
}

/**
 * 録画済み情報を読む (参照: __readRecFileInfo)
 * @param r: CtrlCmdReader
 * @return EdcbRecFileInfo
 */
export const readRecFileInfo = (r: CtrlCmdReader): EdcbRecFileInfo => {
    const structEnd = r.readStructIntro();
    r.pushLimit(structEnd);
    const id = r.readInt();
    const recFilePath = r.readString();
    const title = r.readString();
    const startTime = r.readSystemTime();
    const durationSec = r.readUint();
    const serviceName = r.readString();
    const onid = r.readUshort();
    const tsid = r.readUshort();
    const sid = r.readUshort();
    const eid = r.readUshort();
    const drops = r.readLong();
    const scrambles = r.readLong();
    const recStatus = r.readInt();
    const startTimeEpg = r.readSystemTime();
    const comment = r.readString();
    const programInfo = r.readString();
    const errInfo = r.readString();
    const protectFlag = r.readByte() !== 0;
    r.skipTo(structEnd);
    r.popLimit();
    return {
        id,
        recFilePath,
        title,
        startTime,
        durationSec,
        serviceName,
        onid,
        tsid,
        sid,
        eid,
        drops,
        scrambles,
        recStatus,
        startTimeEpg,
        comment,
        programInfo,
        errInfo,
        protectFlag,
    };
};

/**
 * 録画済み情報を書く (参照: __writeRecFileInfo / __writeRecFileInfo2)。保護の変更 (CHG_PROTECT_RECINFO2) は
 * 保護の印つきで、取得した情報をそのまま書き戻す
 * @param w: CtrlCmdWriter
 * @param v: EdcbRecFileInfo
 * @param withProtectFlag: boolean
 */
export const writeRecFileInfo = (w: CtrlCmdWriter, v: EdcbRecFileInfo, withProtectFlag: boolean): void => {
    const pos = w.reserveLengthPlaceholder();
    w.writeInt(v.id);
    w.writeString(v.recFilePath);
    w.writeString(v.title);
    w.writeSystemTime(v.startTime);
    w.writeUint(v.durationSec);
    w.writeString(v.serviceName);
    w.writeUshort(v.onid);
    w.writeUshort(v.tsid);
    w.writeUshort(v.sid);
    w.writeUshort(v.eid);
    w.writeLong(v.drops);
    w.writeLong(v.scrambles);
    w.writeInt(v.recStatus);
    w.writeSystemTime(v.startTimeEpg);
    w.writeString(v.comment);
    w.writeString(v.programInfo);
    w.writeString(v.errInfo);
    if (withProtectFlag === true) {
        w.writeByte(v.protectFlag ? 1 : 0);
    }
    w.patchLength(pos, w.length - pos);
};

/** EDCB の自動予約 (EPG 自動予約) の検索条件のうち、画面に出すもの (参照: SearchKeyInfo)。書き戻し用に生の値も保持する */
export interface EdcbAutoAddData {
    dataId: number;
    andKey: string;
    notKey: string;
    /** 検索条件が無効 (自動予約を止めている) */
    keyDisabled: boolean;
    caseSensitive: boolean;
    regExp: boolean;
    titleOnly: boolean;
    /** 放送局の条件 (onid << 32 | tsid << 16 | sid)。空は全局 */
    serviceKeys: bigint[];
    contentCount: number;
    dateCount: number;
    aimai: boolean;
    /** ジャンルの条件 (content_nibble は上位 1 バイトが大分類、下位 1 バイトが中分類。0xFF は指定なし) */
    contents: EdcbSearchContent[];
    /** 曜日・時間帯の条件 */
    dates: EdcbSearchDate[];
    videoList: number[];
    audioList: number[];
    /** ジャンルの条件を除外にする (not_contet_flag) */
    notContent: boolean;
    /** 日時の条件を除外にする */
    notDate: boolean;
    /** 0 = 無料・有料とも / 1 = 無料のみ / 2 = 有料のみ */
    freeCa: number;
    /** 番組の長さの条件 (分。0 は指定なし) */
    durationMin: number;
    durationMax: number;
    /** 録画済みの同じ番組を除くか (chk_rec_end) */
    chkRecEnd: boolean;
    /** 録画済みを確認する日数 (chk_rec_day。40000 以上は「局を問わない」の印を含む生の値) */
    chkRecDay: number;
    recSetting: EdcbRecSettingData;
    /** この条件で予約した件数 */
    addCount: number;
    /** 検索キーワードの文字列そのまま (無効・大文字小文字・番組の長さの接頭辞を含む)。書き戻しに使う */
    rawAndKey: string;
    /** キーワードの文字列より後ろの検索条件のバイト列 (除外キーワード以降。書き戻しにそのまま使う) */
    rawKeyRest: Buffer;
    /** 自動予約の構造体の末尾 (予約件数より後ろ) のバイト列 */
    rawTrailingBytes: Buffer;
}

/** ジャンルの条件 1 件 (参照: ContentData) */
export interface EdcbSearchContent {
    contentNibble: number;
    userNibble: number;
}

/** 曜日・時間帯の条件 1 件 (参照: SearchDateInfo)。曜日は 0 = 日曜 */
export interface EdcbSearchDate {
    startDayOfWeek: number;
    startHour: number;
    startMin: number;
    endDayOfWeek: number;
    endHour: number;
    endMin: number;
}

const swapUshort = (v: number): number => ((v >> 8) | (v << 8)) & 0xffff;

const readSearchContent = (r: CtrlCmdReader): EdcbSearchContent => {
    const end = r.readStructIntro();
    r.pushLimit(end);
    const contentNibble = swapUshort(r.readUshort());
    const userNibble = swapUshort(r.readUshort());
    r.skipTo(end);
    r.popLimit();

    return { contentNibble, userNibble };
};

const readSearchDate = (r: CtrlCmdReader): EdcbSearchDate => {
    const end = r.readStructIntro();
    r.pushLimit(end);
    const startDayOfWeek = r.readByte();
    const startHour = r.readUshort();
    const startMin = r.readUshort();
    const endDayOfWeek = r.readByte();
    const endHour = r.readUshort();
    const endMin = r.readUshort();
    r.skipTo(end);
    r.popLimit();

    return { startDayOfWeek, startHour, startMin, endDayOfWeek, endHour, endMin };
};

/** 検索キーワードの先頭に付く「条件を無効にする」印 (参照: key_disabled) */
export const EDCB_AUTO_ADD_DISABLED_PREFIX = '^!{999}';

/**
 * 自動予約を読む (参照: __readAutoAddData / __readSearchKeyInfo)。画面に出さない条件はバイト列のまま保持する
 * @param r: CtrlCmdReader
 * @return EdcbAutoAddData
 */
/**
 * EDCB の除外キーワードを、メモ欄 (先頭の ":note:xxx"。空白は \\s、全角空白は \\m、\\ は \\\\) と本来の除外キーワードに分ける
 * @param notKey: string
 * @return { note: string; exclude: string }
 */
export const splitEdcbNotKey = (notKey: string): { note: string; exclude: string } => {
    const match = /^:note:([^ \u3000]*)[ \u3000]?/.exec(notKey);
    if (match === null) {
        return { note: '', exclude: notKey };
    }

    return {
        note: match[1].replace(/\\s/g, ' ').replace(/\\m/g, '\u3000').replace(/\\\\/g, '\\'),
        exclude: notKey.slice(match[0].length),
    };
};

/**
 * メモ欄と除外キーワードを EDCB の除外キーワードの形にまとめる ([splitEdcbNotKey] の逆)
 * @param note: string
 * @param exclude: string
 * @return string
 */
export const joinEdcbNotKey = (note: string, exclude: string): string => {
    if (note === '') {
        return exclude;
    }
    const escaped = note
        .replace(/\\/g, '\\\\')
        .replace(/ /g, '\\s')
        .replace(/\u3000/g, '\\m');

    return `:note:${escaped}${exclude === '' ? '' : ` ${exclude}`}`;
};

export const readAutoAddData = (r: CtrlCmdReader): EdcbAutoAddData => {
    const structEnd = r.readStructIntro();
    r.pushLimit(structEnd);
    const dataId = r.readInt();

    // 検索条件: キーワードの文字列だけ先に読み、残りはバイト列のまま持つ (書き戻しで一切変えない)
    const keyEnd = r.readStructIntro();
    r.pushLimit(keyEnd);
    const rawAndKey = r.readString();
    const rawKeyRest = r.readRaw(keyEnd - r.position);
    r.skipTo(keyEnd);
    r.popLimit();

    let andKey = rawAndKey;
    const keyDisabled = andKey.startsWith(EDCB_AUTO_ADD_DISABLED_PREFIX);
    andKey = keyDisabled ? andKey.slice(EDCB_AUTO_ADD_DISABLED_PREFIX.length) : andKey;
    const caseSensitive = andKey.startsWith('C!{999}');
    andKey = caseSensitive ? andKey.slice('C!{999}'.length) : andKey;
    // 番組の長さの条件 (D!{1xxxxxxxx}。上位 4 桁が最短、下位 4 桁が最長の分) を取り出す
    let durationMin = 0;
    let durationMax = 0;
    if (/^D!\{1\d{8}\}/.test(andKey)) {
        const packed = Number(andKey.slice(3, 12));
        durationMin = Math.floor(packed / 10000) % 10000;
        durationMax = packed % 10000;
        andKey = andKey.slice(13);
    }

    const kr = new CtrlCmdReader(rawKeyRest);
    const notKey = kr.readString();
    const regExp = kr.readInt() !== 0;
    const titleOnly = kr.readInt() !== 0;
    const contents = kr.readVector(readSearchContent);
    const dates = kr.readVector(readSearchDate);
    const contentCount = contents.length;
    const dateCount = dates.length;
    const serviceKeys = kr.readVector(rr => rr.readLong());
    const videoList = kr.readVector(rr => rr.readUshort());
    const audioList = kr.readVector(rr => rr.readUshort());
    const aimai = kr.readByte() !== 0;
    const notContent = kr.readByte() !== 0;
    const notDate = kr.readByte() !== 0;
    const freeCa = kr.readByte();
    const chkRecEnd = kr.readByte() !== 0;
    const chkRecDay = kr.readUshort();

    const recSetting = readRecSettingData(r);
    const addCount = r.readInt();
    const rawTrailingBytes = r.readRaw(structEnd - r.position);
    r.skipTo(structEnd);
    r.popLimit();
    return {
        dataId,
        andKey,
        notKey,
        keyDisabled,
        caseSensitive,
        regExp,
        titleOnly,
        serviceKeys,
        contentCount,
        dateCount,
        aimai,
        contents,
        dates,
        videoList,
        audioList,
        notContent,
        notDate,
        freeCa,
        durationMin,
        durationMax,
        chkRecEnd,
        chkRecDay,
        recSetting,
        addCount,
        rawAndKey,
        rawKeyRest,
        rawTrailingBytes,
    };
};

/**
 * 自動予約を書く (参照: __writeAutoAddData)。読んだ構造の生の値をそのまま書き戻す。
 * 検索条件を無効にする・戻すときは、キーワードの先頭の印だけを足し引きした rawAndKey を渡す
 * @param w: CtrlCmdWriter
 * @param v: EdcbAutoAddData
 */
export const writeAutoAddData = (w: CtrlCmdWriter, v: EdcbAutoAddData): void => {
    const pos = w.reserveLengthPlaceholder();
    w.writeInt(v.dataId);
    const keyPos = w.reserveLengthPlaceholder();
    w.writeString(v.rawAndKey);
    w.writeRaw(v.rawKeyRest);
    w.patchLength(keyPos, w.length - keyPos);
    writeRecSettingData(w, v.recSetting);
    w.writeInt(v.addCount);
    w.writeRaw(v.rawTrailingBytes);
    w.patchLength(pos, w.length - pos);
};

/** EDCB の自動予約 (プログラム。曜日・時刻を指定する自動予約) (参照: ManualAutoAddData) */
export interface EdcbManualAutoAddData {
    dataId: number;
    /** 曜日のビット (bit0 = 日曜) */
    dayOfWeekFlag: number;
    /** 開始時刻 (その日の 0 時からの秒) */
    startTime: number;
    durationSecond: number;
    title: string;
    stationName: string;
    onid: number;
    tsid: number;
    sid: number;
    recSetting: EdcbRecSettingData;
}

/**
 * 自動予約 (プログラム) を読む (参照: __readManualAutoAddData)
 * @param r: CtrlCmdReader
 * @return EdcbManualAutoAddData
 */
export const readManualAutoAddData = (r: CtrlCmdReader): EdcbManualAutoAddData => {
    const structEnd = r.readStructIntro();
    r.pushLimit(structEnd);
    const dataId = r.readInt();
    const dayOfWeekFlag = r.readByte();
    const startTime = r.readUint();
    const durationSecond = r.readUint();
    const title = r.readString();
    const stationName = r.readString();
    const onid = r.readUshort();
    const tsid = r.readUshort();
    const sid = r.readUshort();
    const recSetting = readRecSettingData(r);
    r.skipTo(structEnd);
    r.popLimit();
    return { dataId, dayOfWeekFlag, startTime, durationSecond, title, stationName, onid, tsid, sid, recSetting };
};

/** 新しい自動予約の検索条件 (画面や他システムから変換して作るもの) */
export interface EdcbAutoAddKeySpec {
    /** 検索キーワード (接頭辞を含まない) */
    andKey: string;
    notKey: string;
    keyDisabled: boolean;
    caseSensitive: boolean;
    regExp: boolean;
    titleOnly: boolean;
    contents: EdcbSearchContent[];
    dates: EdcbSearchDate[];
    serviceKeys: bigint[];
    aimai: boolean;
    notContent: boolean;
    notDate: boolean;
    freeCa: number;
    durationMin: number;
    durationMax: number;
    chkRecEnd: boolean;
    chkRecDay: number;
    /** 映像・音声の条件 (EPGStation には対応がないので、編集では読んだ値をそのまま保つ。省略時は空) */
    videoList?: number[];
    audioList?: number[];
}

/**
 * キーワードの文字列を組み立てる (参照: __writeSearchKeyInfo の先頭)。接頭辞の順は 無効 → 大文字小文字 → 番組の長さ
 * @param spec: EdcbAutoAddKeySpec
 * @return string
 */
export const buildAutoAddRawAndKey = (spec: EdcbAutoAddKeySpec): string => {
    const duration = (spec.durationMin * 10000 + spec.durationMax) % 100000000;

    return (
        (spec.keyDisabled ? EDCB_AUTO_ADD_DISABLED_PREFIX : '') +
        (spec.caseSensitive ? 'C!{999}' : '') +
        (duration > 0 ? `D!{1${duration.toString().padStart(8, '0')}}` : '') +
        spec.andKey
    );
};

/**
 * 検索条件のうちキーワードの文字列より後ろのバイト列を組み立てる (参照: __writeSearchKeyInfo)。
 * 読んだ自動予約から作り直すと、元の rawKeyRest と一致する (実機で確認)
 * @param spec: EdcbAutoAddKeySpec
 * @return Buffer
 */
export const buildAutoAddKeyRest = (spec: EdcbAutoAddKeySpec, withChkRecEnd: boolean = true): Buffer => {
    const w = new CtrlCmdWriter();
    w.writeString(spec.notKey);
    w.writeInt(spec.regExp ? 1 : 0);
    w.writeInt(spec.titleOnly ? 1 : 0);
    w.writeVector((w2, c: EdcbSearchContent) => {
        const pos = w2.reserveLengthPlaceholder();
        w2.writeUshort(swapUshort(c.contentNibble));
        w2.writeUshort(swapUshort(c.userNibble));
        w2.patchLength(pos, w2.length - pos);
    }, spec.contents);
    w.writeVector((w2, d: EdcbSearchDate) => {
        const pos = w2.reserveLengthPlaceholder();
        w2.writeByte(d.startDayOfWeek);
        w2.writeUshort(d.startHour);
        w2.writeUshort(d.startMin);
        w2.writeByte(d.endDayOfWeek);
        w2.writeUshort(d.endHour);
        w2.writeUshort(d.endMin);
        w2.patchLength(pos, w2.length - pos);
    }, spec.dates);
    w.writeVector((w2, key: bigint) => w2.writeLong(key), spec.serviceKeys);
    w.writeVector((w2, v: number) => w2.writeUshort(v), spec.videoList ?? []);
    w.writeVector((w2, v: number) => w2.writeUshort(v), spec.audioList ?? []);
    w.writeByte(spec.aimai ? 1 : 0);
    w.writeByte(spec.notContent ? 1 : 0);
    w.writeByte(spec.notDate ? 1 : 0);
    w.writeByte(spec.freeCa);
    if (withChkRecEnd === true) {
        w.writeByte(spec.chkRecEnd ? 1 : 0);
        w.writeUshort(spec.chkRecDay);
    }

    return w.toBuffer();
};
