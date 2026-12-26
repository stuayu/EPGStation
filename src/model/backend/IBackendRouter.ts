import type * as apid from '../../../api';
import IBackendProvider, { BackendPurpose } from './IBackendProvider';

/**
 * 取得要求をどのバックエンドへ送るかを決める。
 * 結果の報告 (成功・失敗・上流の増減) も受け、健全性の状態へ反映する。
 */
export default interface IBackendRouter {
    /** 追加バックエンドが登録されているか */
    hasAdditionalBackends(): boolean;
    /**
     * ストリーム取得の候補を優先順に返す。
     * live は useForLive・channels・enabled・maxConcurrent と遮断器で絞り、priority 順にする。
     * record は既定の Mirakurun を先頭に、useForRecording の追加バックエンドを優先順に続ける (追加が無ければ既定の 1 件)。RecordingStreamCreator は候補を順に試す。
     * data-broadcasting は既定の Mirakurun の 1 件だけ
     * @param channelId: apid.ChannelId
     * @param purpose: BackendPurpose
     * @return IBackendProvider[] 候補が無ければ空配列
     */
    selectForStream(channelId: apid.ChannelId, purpose: BackendPurpose): IBackendProvider[];

    /**
     * ストリーム取得の先頭候補を返す。候補が無い場合は例外にする
     * @param channelId: apid.ChannelId
     * @param purpose: BackendPurpose
     * @return IBackendProvider
     */
    selectPrimaryForStream(channelId: apid.ChannelId, purpose: BackendPurpose): IBackendProvider;

    /**
     * ストリーム取得を開始したことを報告する (half-open の試験の開始)
     * @param backendId: string
     */
    beginStreamAttempt(backendId: string, owner?: symbol): boolean;
    cancelStreamAttempt?(backendId: string, owner: symbol): void;

    /**
     * 初回データまで届いたことを報告する
     * @param backendId: string
     */
    reportStreamSuccess(backendId: string): void;

    /**
     * 接続失敗・無データ・配信中の上流切断を報告する
     * @param backendId: string
     * @param message: string
     */
    reportStreamFailure(backendId: string, message: string): void;

    /**
     * 上流を 1 本張ったことを報告する (maxConcurrent の判定用)
     * @param backendId: string
     */
    retainUpstream(backendId: string): void;

    /**
     * 上流を 1 本閉じたことを報告する
     * @param backendId: string
     */
    releaseUpstream(backendId: string): void;
}
