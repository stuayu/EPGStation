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
        recMode, priority, tuijyuuFlag, serviceMode, pittariFlag, batFilePath,
        recFolderList, suspendMode, rebootFlag, useMarginFlag, startMargin, endMargin,
        continueRecFlag, partialRecFlag, tunerId, partialRecFolder, rawTrailingBytes,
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
        title, startTime, durationSecond, stationName, onid, tsid, sid, eid, comment,
        reserveId, overlapMode, startTimeEpg, recSetting, recFileNameList,
        rawByteAfterReserveId, rawStringAfterOverlapMode, rawIntAfterRecSetting,
        rawTrailingInt, rawTrailingBytes,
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
        onid, tsid, sid, serviceType, partialReceptionFlag,
        serviceProviderName, serviceName, networkName, tsName, remoteControlKeyId,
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
        onid, tsid, sid, eid,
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
