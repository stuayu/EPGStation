import type * as apid from '../../../api';
import IBackendProvider, { BackendPurpose } from './IBackendProvider';

/**
 * 取得要求をどのバックエンドへ送るかを決める
 */
export default interface IBackendRouter {
    /**
     * ストリーム取得の候補を優先順に返す。段階 1 は常に default の 1 件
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
}
