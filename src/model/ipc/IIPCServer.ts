import * as apid from '../../../api';
import { ChildProcess } from 'child_process';
import { EitOnAirRecord } from '../api/schedule/EitOnAirResolver';
import { TransferProgressEvent } from '../transfer/TransferTypes';

export default interface IIPCServer {
    register(child: ChildProcess): void;
    notifyClient(): void;
    /**
     * EIT[p/f] 相当の更新をクライアントへ通知する
     * @param channelIds: number[] 対象の放送局
     */
    notifyOnAirProgramClient(channelIds: number[]): void;
    /**
     * 番組情報の更新をクライアントへ通知する (番組表の即時更新用)
     * @param option: 変更のあった放送局と時間帯
     */
    notifyProgramUpdatedClient(option: { channelIds: number[]; startAt: number | null; endAt: number | null }): void;
    /**
     * 転送ジョブの進捗をクライアントへ通知する (Socket.IO transferProgress)
     * @param event: TransferProgressEvent
     */
    notifyTransferProgressClient(event: TransferProgressEvent): void;
    notifyProgramStartingClient(
        payload: { programId: number; channelId: number; name: string; startAt: number; minutesBefore: number },
        userId: number | null,
        notificationTargetCount: number,
    ): void;
    notifyEitPresent(channelId: number, event: EitOnAirRecord): void;
    /** Service から受け取ったエンコード・配信状況を返す */
    setDirectEncode(addOption: apid.AddEncodeProgramOption): void;
    getPowerActivity(): {
        encodeRecordedIds?: number[];
        encodeRunningCount: number;
        encodeWaitingCount: number;
        liveStreamCount: number;
        recordedStreamCount: number;
        updatedAt: number;
    };
    /** 休止予定を Service の Socket.IO へ転送する */
    notifyPowerSuspending(value: { action: string; executeAt: number }): void;
}
