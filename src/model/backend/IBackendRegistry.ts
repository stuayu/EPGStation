import IBackendProvider, { BackendKind } from './IBackendProvider';

/** 1 バックエンドの登録内容 (設定から決まる。取得経路の選択と状態表示に使う) */
export interface BackendPolicy {
    id: string;
    name: string;
    kind: BackendKind;
    /** 既定の Mirakurun (mirakurunPath) か。先頭に並ぶ */
    isDefault: boolean;
    priority: number;
    enabled: boolean;
    useForLive: boolean;
    useForRecording: boolean;
    /** 使う channelId の許可リスト。null は全部 */
    channels: number[] | null;
    /** 同時に張る上流の上限。null は無制限 */
    maxConcurrent: number | null;
    /** 認証情報を伏せた接続先 (表示用) */
    displayUrl: string;
}

/** 登録済みのバックエンド 1 件 (実体と登録内容) */
export interface BackendRegistryEntry {
    provider: IBackendProvider;
    policy: BackendPolicy;
}

/**
 * 登録済みのバックエンドを id で引けるようにする。
 * config.backends の変更は取得時に検出して反映する (ホットリロード)
 */
export default interface IBackendRegistry {
    /**
     * 登録済みの全バックエンドを登録順に返す
     * @return IBackendProvider[]
     */
    getAll(): IBackendProvider[];

    /**
     * 登録済みの全バックエンドを、登録内容 (policy) つきで返す。既定の Mirakurun が先頭
     * @return BackendRegistryEntry[]
     */
    getEntries(): BackendRegistryEntry[];

    /**
     * id でバックエンドを返す
     * @param id: string
     * @return IBackendProvider | undefined 未登録なら undefined
     */
    get(id: string): IBackendProvider | undefined;
}
