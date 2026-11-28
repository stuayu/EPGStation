import { inject, injectable } from 'inversify';
import type * as apid from '../../../api';
import IBackendProvider, { BackendPurpose, DEFAULT_BACKEND_ID } from './IBackendProvider';
import IBackendRegistry from './IBackendRegistry';
import IBackendRouter from './IBackendRouter';

/**
 * 取得要求の振り分け。段階 1 は振る舞いを変えないため、常に default を返す。
 * 段階 2 以降で channelId / purpose から候補を絞る (引数は今は使わない)。
 */
@injectable()
export default class BackendRouter implements IBackendRouter {
    private registry: IBackendRegistry;

    constructor(@inject('IBackendRegistry') registry: IBackendRegistry) {
        this.registry = registry;
    }

    /**
     * ストリーム取得の候補を優先順に返す。段階 1 は常に default の 1 件
     * @param _channelId: apid.ChannelId 段階 2 以降で使う
     * @param _purpose: BackendPurpose 段階 2 以降で使う
     * @return IBackendProvider[]
     */
    public selectForStream(_channelId: apid.ChannelId, _purpose: BackendPurpose): IBackendProvider[] {
        const defaultProvider = this.registry.get(DEFAULT_BACKEND_ID);

        return defaultProvider === undefined ? [] : [defaultProvider];
    }

    /**
     * ストリーム取得の先頭候補を返す。候補が無い場合は例外にする
     * @param channelId: apid.ChannelId
     * @param purpose: BackendPurpose
     * @return IBackendProvider
     */
    public selectPrimaryForStream(channelId: apid.ChannelId, purpose: BackendPurpose): IBackendProvider {
        const [provider] = this.selectForStream(channelId, purpose);
        if (provider === undefined) {
            throw new Error(`BackendIsNotAvailable: channelId: ${channelId}, purpose: ${purpose}`);
        }

        return provider;
    }
}
