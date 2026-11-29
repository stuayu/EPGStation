import * as http from 'http';
import * as apid from '../../../../api';
import { TransferProgressEvent } from '../../transfer/TransferTypes';

export default interface ISocketIOManageModel {
    initialize(servers: http.Server[]): void;
    notifyClient(): void;
    notifyPlaybackDiagnostic(event: apid.PlaybackDiagnosticEvent, userId: number | null): void;
    /**
     * EIT[p/f] 相当 (現在放送中 / 直後に始まる番組) の更新をクライアントへ通知する
     * @param channelIds: number[] 対象の放送局
     */
    notifyOnAirProgramUpdated(channelIds: number[]): void;
    /**
     * 番組情報の更新を通知する (変更のあった放送局と時間帯を添える)
     * @param option: { channelIds: number[]; startAt: number | null; endAt: number | null }
     */
    notifyProgramUpdated(option: { channelIds: number[]; startAt: number | null; endAt: number | null }): void;
    notifyProgramStarting(
        payload: { programId: number; channelId: number; name: string; startAt: number; minutesBefore: number },
        userId: number | null,
        notificationTargetCount: number,
    ): void;
    notifyUpdateEncodeProgress(): void;
    /** 転送ジョブの進捗を接続中のクライアントへ送る (Socket.IO transferProgress) */
    notifyTransferProgress(event: TransferProgressEvent): void;
    notifyPowerSuspending(value: { action: string; executeAt: number }): void;
}
