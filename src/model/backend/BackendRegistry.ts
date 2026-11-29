import { inject, injectable, multiInject } from 'inversify';
import IConfiguration from '../IConfiguration';
import ILogger from '../ILogger';
import ILoggerModel from '../ILoggerModel';
import BackendConfigResolver, { BackendConfigDescriptor } from './BackendConfigResolver';
import BackendUrlRedactor from './BackendUrlRedactor';
import IBackendProvider, { DEFAULT_BACKEND_ID } from './IBackendProvider';
import IBackendRegistry, { BackendPolicy, BackendRegistryEntry } from './IBackendRegistry';
import MirakurunUrlBackendProvider from './MirakurunUrlBackendProvider';

/** config.backends から作った provider とその設定の指紋 */
interface UrlProviderSlot {
    key: string;
    provider: MirakurunUrlBackendProvider;
}

/**
 * 登録済みバックエンドを保持する。
 *
 * - 'IBackendProvider' として DI で bind された provider (既定の Mirakurun) は常に保持する
 * - config.backends の各要素は URL ごとの MirakurunUrlBackendProvider を作る
 * - 設定が変わったことは取得のたびに検出し、変わった要素だけ作り直す。接続先・種別が同じ provider は使い回す
 * - 外された provider は保持を解くだけで閉じない (使用中の枝・lease が参照を持つため)
 *
 * id の重複は登録時に例外にする (同じ id が二つあると経路の選択が不定になるため)。
 */
@injectable()
export default class BackendRegistry implements IBackendRegistry {
    private static readonly DEFAULT_NAME = '既定 (mirakurunPath)';

    private readonly injectedProviders: IBackendProvider[];
    private readonly configuration: IConfiguration | undefined;
    private readonly log: ILogger | undefined;
    private entries: BackendRegistryEntry[] = [];
    private slots = new Map<string, UrlProviderSlot>();
    private signature: string | null = null;

    /**
     * @param providers: IBackendProvider[] DI で登録された provider (既定の Mirakurun)
     * @param configuration: IConfiguration 省略時は config.backends を読まない (テスト用)
     * @param loggerModel: ILoggerModel 省略時は警告を出さない
     */
    constructor(
        @multiInject('IBackendProvider') providers: IBackendProvider[],
        @inject('IConfiguration') configuration?: IConfiguration,
        @inject('ILoggerModel') loggerModel?: ILoggerModel,
    ) {
        const ids = new Set<string>();
        for (const provider of providers) {
            if (ids.has(provider.id) === true) {
                throw new Error(`BackendIdIsDuplicated: ${provider.id}`);
            }
            ids.add(provider.id);
        }
        this.injectedProviders = providers;
        this.configuration = configuration;
        this.log = loggerModel?.getLogger();
        this.sync();
    }

    /**
     * 登録済みの全バックエンドを登録順に返す (既定の Mirakurun が先頭)
     * @return IBackendProvider[]
     */
    public getAll(): IBackendProvider[] {
        return this.getEntries().map(entry => entry.provider);
    }

    /**
     * 登録済みの全バックエンドを、登録内容つきで返す
     * @return BackendRegistryEntry[]
     */
    public getEntries(): BackendRegistryEntry[] {
        this.sync();

        return [...this.entries];
    }

    /**
     * id でバックエンドを返す
     * @param id: string
     * @return IBackendProvider | undefined
     */
    public get(id: string): IBackendProvider | undefined {
        return this.getEntries().find(entry => entry.provider.id === id)?.provider;
    }

    /**
     * 設定の指紋が変わっていたら登録内容を組み直す
     */
    private sync(): void {
        const config = this.configuration?.getConfig();
        const resolution =
            config === undefined
                ? { backends: [] as BackendConfigDescriptor[], errors: [] as string[] }
                : BackendConfigResolver.resolve(config.backends);
        const defaultUrl = config === undefined ? '' : BackendUrlRedactor.redactUrl(config.mirakurunPath);
        const signature = JSON.stringify({ defaultUrl, backends: resolution.backends, errors: resolution.errors });
        if (signature === this.signature) return;

        const injectedIds = new Set(this.injectedProviders.map(provider => provider.id));
        const entries: BackendRegistryEntry[] = this.injectedProviders.map(provider => ({
            provider,
            policy: this.injectedPolicy(provider, defaultUrl),
        }));
        const next = new Map<string, UrlProviderSlot>();
        const errors = [...resolution.errors];

        for (const descriptor of resolution.backends) {
            if (injectedIds.has(descriptor.id) === true) {
                errors.push(`backends の id ${descriptor.id} は既定のバックエンドと重複している`);
                continue;
            }
            const key = JSON.stringify([descriptor.kind, descriptor.url, descriptor.apiPath]);
            const previous = this.slots.get(descriptor.id);
            let slot = previous?.key === key ? previous : undefined;
            if (slot === undefined) {
                slot = {
                    key,
                    provider: new MirakurunUrlBackendProvider({
                        id: descriptor.id,
                        kind: descriptor.kind,
                        url: descriptor.url,
                        apiPath: descriptor.apiPath,
                    }),
                };
                this.log?.system.info(
                    `backend ${previous === undefined ? 'added' : 'replaced'}: ${descriptor.id} (${BackendUrlRedactor.redactUrl(descriptor.url)})`,
                );
            }
            next.set(descriptor.id, slot);
            entries.push({ provider: slot.provider, policy: this.descriptorPolicy(descriptor) });
        }

        for (const id of this.slots.keys()) {
            if (next.has(id) === false) {
                this.log?.system.info(`backend removed from config: ${id}`);
            }
        }
        for (const error of errors) {
            this.log?.system.warn(`backends 設定を無視した: ${error}`);
        }

        this.slots = next;
        this.entries = entries;
        this.signature = signature;
    }

    /**
     * DI で登録された provider の登録内容
     * @param provider: IBackendProvider
     * @param defaultUrl: string 表示用の既定の接続先
     * @return BackendPolicy
     */
    private injectedPolicy(provider: IBackendProvider, defaultUrl: string): BackendPolicy {
        const isDefault = provider.id === DEFAULT_BACKEND_ID;

        return {
            id: provider.id,
            name: isDefault ? BackendRegistry.DEFAULT_NAME : provider.id,
            kind: provider.kind,
            isDefault,
            priority: 0,
            enabled: true,
            useForLive: true,
            useForRecording: isDefault,
            channels: null,
            maxConcurrent: null,
            displayUrl: isDefault ? defaultUrl : '',
        };
    }

    /**
     * config.backends の 1 件の登録内容
     * @param descriptor: BackendConfigDescriptor
     * @return BackendPolicy
     */
    private descriptorPolicy(descriptor: BackendConfigDescriptor): BackendPolicy {
        return {
            id: descriptor.id,
            name: descriptor.name,
            kind: descriptor.kind,
            isDefault: false,
            priority: descriptor.priority,
            enabled: descriptor.enabled,
            useForLive: descriptor.useForLive,
            useForRecording: descriptor.useForRecording,
            channels: descriptor.channels,
            maxConcurrent: descriptor.maxConcurrent,
            displayUrl: BackendUrlRedactor.redactUrl(descriptor.url),
        };
    }
}
