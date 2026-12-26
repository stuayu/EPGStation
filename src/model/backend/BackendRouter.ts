import { inject, injectable, optional } from 'inversify';
import type * as apid from '../../../api';
import IBackendHealthMonitor from './IBackendHealthMonitor';
import IBackendProvider, { BackendPurpose, DEFAULT_BACKEND_ID } from './IBackendProvider';
import IBackendRegistry, { BackendRegistryEntry } from './IBackendRegistry';
import IBackendRouter from './IBackendRouter';

/**
 * 取得要求の振り分け。
 *
 * - live: useForLive・channels・enabled・maxConcurrent と遮断器で絞り、priority 順に並べる。
 *   単一の既定 Mirakurun だけの構成では、遮断器を適用せず従来どおり接続を試す。
 * - record: 既定の Mirakurun を先頭に、useForRecording の追加バックエンドを priority 順に続ける (Cold Standby)
 * - data-broadcasting: 従来どおり既定の Mirakurun だけ
 *
 * 健全性の状態は IBackendHealthMonitor が持つ。監視を渡さない (テスト等) と絞り込みは行わない。
 */
@injectable()
export default class BackendRouter implements IBackendRouter {
    private registry: IBackendRegistry;
    private healthMonitor: IBackendHealthMonitor | undefined;

    public hasAdditionalBackends(): boolean {
        return this.registry.getEntries().some(entry => entry.policy.isDefault === false);
    }

    /**
     * @param registry: IBackendRegistry
     * @param healthMonitor: IBackendHealthMonitor 省略時は遮断器・上限を見ない
     */
    constructor(
        @inject('IBackendRegistry') registry: IBackendRegistry,
        @optional() @inject('IBackendHealthMonitor') healthMonitor?: IBackendHealthMonitor,
    ) {
        this.registry = registry;
        this.healthMonitor = healthMonitor;
    }

    /**
     * ストリーム取得の候補を優先順に返す
     * @param channelId: apid.ChannelId
     * @param purpose: BackendPurpose
     * @return IBackendProvider[]
     */
    public selectForStream(channelId: apid.ChannelId, purpose: BackendPurpose): IBackendProvider[] {
        if (purpose === 'record') return this.selectRecordingCandidates(channelId);
        if (purpose !== 'live') {
            const defaultProvider = this.registry.get(DEFAULT_BACKEND_ID);

            return defaultProvider === undefined ? [] : [defaultProvider];
        }

        const monitor = this.healthMonitor;
        monitor?.ensureStarted();
        const candidates = this.registry
            .getEntries()
            .filter(entry => this.isLiveEligible(entry, channelId))
            .sort(compareByPriority)
            .map(entry => entry.provider);
        if (monitor === undefined) return candidates;

        // 追加バックエンドの無い従来構成では、遮断によって既存の接続動作を変えない。
        if (this.registry.getEntries().length === 1 && candidates[0]?.id === DEFAULT_BACKEND_ID) return candidates;

        const localCandidates = candidates.filter(provider =>
            monitor.canAttemptLocally === undefined
                ? monitor.canAttempt(provider.id)
                : monitor.canAttemptLocally(provider.id),
        );
        const available = localCandidates.filter(provider => !(monitor.isRemoteOpen?.(provider.id) ?? false));
        return available.length === 0 ? localCandidates : available;
    }

    /**
     * 録画の候補を返す。既定の Mirakurun は useForRecording に関係なく常に先頭に置く (従来どおり)。
     * 追加バックエンドは useForRecording・enabled・channels を満たし、遮断中でないものを priority 順に続ける。
     * 追加バックエンドが無ければ既定の 1 件だけになり、従来の録画経路と同じ。
     * @param channelId: apid.ChannelId
     * @return IBackendProvider[]
     */
    private selectRecordingCandidates(channelId: apid.ChannelId): IBackendProvider[] {
        const defaultProvider = this.registry.get(DEFAULT_BACKEND_ID);
        // Operator は録画の経路でだけ監視を始める (Service 側は配信の Router が起動する)
        if (this.hasAdditionalBackends()) this.healthMonitor?.ensureStarted();
        const additional = this.registry
            .getEntries()
            .filter(entry => entry.policy.isDefault === false && this.isRecordingEligible(entry, channelId))
            .sort(compareByPriority)
            .map(entry => entry.provider)
            .filter(
                provider =>
                    this.healthMonitor?.canAttemptLocally?.(provider.id) ??
                    this.healthMonitor?.canAttempt(provider.id) ??
                    true,
            );

        const candidates = defaultProvider === undefined ? additional : [defaultProvider, ...additional];
        if (this.healthMonitor?.isRemoteOpen === undefined) return candidates;
        return [
            ...candidates.filter(provider => !this.healthMonitor?.isRemoteOpen(provider.id)),
            ...candidates.filter(provider => this.healthMonitor?.isRemoteOpen(provider.id)),
        ];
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

    /**
     * ストリーム取得の試験開始を報告する
     * @param backendId: string
     */
    public beginStreamAttempt(backendId: string, owner?: symbol): boolean {
        if (this.registry.getEntries().length === 1 && backendId === DEFAULT_BACKEND_ID) return true;
        return this.healthMonitor?.beginStreamAttempt(backendId, owner) ?? true;
    }

    public cancelStreamAttempt(backendId: string, owner: symbol): void {
        this.healthMonitor?.cancelStreamAttempt?.(backendId, owner);
    }

    /**
     * 初回データまで届いたことを報告する
     * @param backendId: string
     */
    public reportStreamSuccess(backendId: string): void {
        this.healthMonitor?.reportStreamSuccess(backendId);
    }

    /**
     * 接続失敗・無データ・配信中の上流切断を報告する
     * @param backendId: string
     * @param message: string
     */
    public reportStreamFailure(backendId: string, message: string): void {
        this.healthMonitor?.reportStreamFailure(backendId, message);
    }

    /**
     * 上流を 1 本張ったことを報告する
     * @param backendId: string
     */
    public retainUpstream(backendId: string): void {
        this.healthMonitor?.retainUpstream(backendId);
    }

    /**
     * 上流を 1 本閉じたことを報告する
     * @param backendId: string
     */
    public releaseUpstream(backendId: string): void {
        this.healthMonitor?.releaseUpstream(backendId);
    }

    /**
     * 録画の候補として使ってよいか (遮断器と既定の除外を除く条件)
     * @param entry: BackendRegistryEntry
     * @param channelId: apid.ChannelId
     * @return boolean
     */
    private isRecordingEligible(entry: BackendRegistryEntry, channelId: apid.ChannelId): boolean {
        const policy = entry.policy;
        if (policy.enabled === false || policy.useForRecording === false) return false;
        if (policy.channels !== null && policy.channels.includes(channelId) === false) return false;

        return true;
    }

    /**
     * ライブの候補として使ってよいか (遮断器以外の条件)
     * @param entry: BackendRegistryEntry
     * @param channelId: apid.ChannelId
     * @return boolean
     */
    private isLiveEligible(entry: BackendRegistryEntry, channelId: apid.ChannelId): boolean {
        const policy = entry.policy;
        if (policy.enabled === false || policy.useForLive === false) return false;
        if (policy.channels !== null && policy.channels.includes(channelId) === false) return false;
        if (policy.maxConcurrent !== null) {
            const active = this.healthMonitor?.getActiveUpstreams(policy.id) ?? 0;
            if (active >= policy.maxConcurrent) return false;
        }

        return true;
    }
}

/**
 * priority の小さい順 (同順位は登録順)
 * @param a: BackendRegistryEntry
 * @param b: BackendRegistryEntry
 * @return number
 */
function compareByPriority(a: BackendRegistryEntry, b: BackendRegistryEntry): number {
    return a.policy.priority - b.policy.priority;
}
