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
    /** この枝の上流を受けているバックエンドの id */
    backendId: string;
}

/** 同じ channelId の上流を別のバックエンドへ切り替えたこと */
export interface LiveStreamSourceBackendSwitch {
    channelId: apid.ChannelId;
    /** 切り替え前のバックエンド (初回の候補失敗から切り替えたときは失敗したほう) */
    fromBackendId: string;
    toBackendId: string;
    /** 切り替えの理由 (候補の失敗内容、または配信中の上流切断の内容) */
    reason: string;
    /** epoch ms */
    at: number;
}

export default interface ILiveStreamSourceManageModel {
    /**
     * channelId 単位で共有する Mirakurun 受信から配信枝を取得する
     * @param channelId: apid.ChannelId
     * @param priority: number Mirakurun の受信優先度
     * @return Promise<LiveStreamSourceLease>
     */
    acquire(channelId: apid.ChannelId, priority: number): Promise<LiveStreamSourceLease>;

    /**
     * バックエンドの切り替えを購読する。戻り値の関数で購読を外す
     * @param listener: (event: LiveStreamSourceBackendSwitch) => void
     * @return () => void
     */
    onBackendSwitch(listener: (event: LiveStreamSourceBackendSwitch) => void): () => void;
}
