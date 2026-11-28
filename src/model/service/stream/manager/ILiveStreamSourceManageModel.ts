import internal from 'stream';
import * as apid from '../../../../../api';

/** ライブ共有受信の配信単位 lease */
export interface LiveStreamSourceLease {
    stream: internal.Readable;
    release(): void;
    getStats(): LiveStreamSourceBranchStats;
}

/** 各枝へ書き込んだ量と現在・最大の滞留量 (単位は byte) */
export interface LiveStreamSourceBranchStats {
    sentBytes: number;
    queuedBytes: number;
    maxQueuedBytes: number;
    disconnectReason: string | null;
}

export default interface ILiveStreamSourceManageModel {
    /**
     * channelId 単位で共有する Mirakurun 受信から配信枝を取得する
     * @param channelId: apid.ChannelId
     * @param priority: number Mirakurun の受信優先度
     * @return Promise<LiveStreamSourceLease>
     */
    acquire(channelId: apid.ChannelId, priority: number): Promise<LiveStreamSourceLease>;
}
