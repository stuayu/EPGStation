import { createHash } from 'node:crypto';
import { CtrlCmdWriter } from './ctrlcmd/CtrlCmdCodec';
import { EdcbReserveData, writeRecSettingData } from './ctrlcmd/CtrlCmdStructs';

export type EdcbServiceDataMode = 'default' | 'none' | 'caption' | 'data' | 'both';

// EDCB Common/CommonDef.h: RECSERVICEMODE_SET/CAP/DATA.
const SET = 0x01,
    CAP = 0x10,
    DATA = 0x20;
export function readServiceDataMode(raw: number): EdcbServiceDataMode {
    if (!(raw & SET)) return 'default';
    return raw & CAP ? (raw & DATA ? 'both' : 'caption') : raw & DATA ? 'data' : 'none';
}
export function writeServiceDataMode(raw: number, mode: EdcbServiceDataMode): number {
    // 既定に戻すときは無効化されたビットも保持する。EDCB側はSETなしなら既定値を採用する。
    if (mode === 'default') return (raw & ~SET) >>> 0;
    const flags =
        SET | (mode === 'caption' || mode === 'both' ? CAP : 0) | (mode === 'data' || mode === 'both' ? DATA : 0);
    return ((raw & ~(SET | CAP | DATA)) | flags) >>> 0;
}

/** 予約の同一性・編集対象と未知の録画設定を含む。実行中の重複状態等は含めない。 */
export function reserveRevision(reserve: EdcbReserveData): string {
    const writer = new CtrlCmdWriter();
    writeRecSettingData(writer, reserve.recSetting);
    return createHash('sha256')
        .update('edcb-reserve-v1\0')
        .update(
            JSON.stringify([
                reserve.reserveId,
                reserve.title,
                reserve.startTime,
                reserve.durationSecond,
                reserve.stationName,
                reserve.onid,
                reserve.tsid,
                reserve.sid,
                reserve.eid,
                reserve.comment,
                reserve.startTimeEpg,
            ]),
        )
        .update(writer.toBuffer())
        .digest('hex');
}
