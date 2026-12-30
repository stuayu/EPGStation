import type * as http from 'http';
import type { Readable } from 'stream';
import type * as mapid from '../../../node_modules/mirakurun/api';
import type * as apid from '../../../api';
import IConfiguration from '../IConfiguration';
import IMirakurunClientModel from '../IMirakurunClientModel';
import { createMirakurunClient } from '../MirakurunClientModel';
import MirakurunBackendProvider from './MirakurunBackendProvider';
import IBackendProvider, {
    BackendCapabilities,
    BackendChannelStreamRequest,
    BackendKind,
    BackendProgramStreamRequest,
    BackendProgramsQuery,
    BackendServiceStreamRequest,
    BackendServicesQuery,
} from './IBackendProvider';

/** config.backends の 1 件から作る、URL 指定の Mirakurun 互換バックエンド */
export interface MirakurunUrlBackendOptions {
    id: string;
    kind: 'mirakurun' | 'mirakc';
    url: string;
    apiPath?: string;
}

/**
 * URL ごとに生成する Mirakurun 互換バックエンド。
 * 呼び出しの実体は MirakurunBackendProvider へ委譲する (既定の Mirakurun と同じ経路を通すため)。
 * DI には載せない (設定から Registry が生成する)。
 *
 * 保持するのは Mirakurun client だけで、要求ごとの HTTP 接続は client が都度作る。
 * そのため設定変更で Registry から外れても、使用中の枝・lease が参照を持つ限り動作し続ける。
 */
export default class MirakurunUrlBackendProvider implements IBackendProvider {
    public readonly id: string;
    public readonly kind: BackendKind;
    public readonly capabilities: BackendCapabilities;
    private readonly inner: MirakurunBackendProvider;

    /**
     * @param options: MirakurunUrlBackendOptions 検証済みの設定値
     */
    constructor(options: MirakurunUrlBackendOptions) {
        this.id = options.id;
        this.kind = options.kind;
        const client = createMirakurunClient(options.url, options.apiPath);
        const clientModel = { getClient: () => client } as IMirakurunClientModel;
        const configuration = {
            getConfig: () => ({ tunerServerType: options.kind }),
        } as unknown as IConfiguration;
        this.inner = new MirakurunBackendProvider(clientModel, configuration);
        this.capabilities = this.inner.capabilities;
    }

    /**
     * サービスのストリームを取得する
     * @param req: BackendServiceStreamRequest
     * @return Promise<http.IncomingMessage | Readable>
     */
    public getServiceStream(req: BackendServiceStreamRequest): Promise<http.IncomingMessage | Readable> {
        return this.inner.getServiceStream(req);
    }

    /**
     * 番組単位のストリームを取得する
     * @param req: BackendProgramStreamRequest
     * @return Promise<http.IncomingMessage | Readable>
     */
    public getProgramStream(req: BackendProgramStreamRequest): Promise<http.IncomingMessage | Readable> {
        return this.inner.getProgramStream(req);
    }

    public getChannelStream(req: BackendChannelStreamRequest): Promise<http.IncomingMessage | Readable> {
        return this.inner.getChannelStream(req);
    }

    /**
     * 番組一覧を取得する
     * @param query: BackendProgramsQuery | undefined
     * @return Promise<mapid.Program[]>
     */
    public getPrograms(query?: BackendProgramsQuery): Promise<mapid.Program[]> {
        return this.inner.getPrograms(query);
    }

    /**
     * サービス一覧を取得する
     * @param query: BackendServicesQuery | undefined
     * @return Promise<mapid.Service[]>
     */
    public getServices(query?: BackendServicesQuery): Promise<mapid.Service[]> {
        return this.inner.getServices(query);
    }

    /**
     * チューナー一覧を取得する
     * @return Promise<mapid.TunerDevice[]>
     */
    public getTuners(): Promise<mapid.TunerDevice[]> {
        return this.inner.getTuners();
    }

    /**
     * バックエンドの状態を取得する
     * @return Promise<mapid.Status>
     */
    public getStatus(): Promise<mapid.Status> {
        return this.inner.getStatus();
    }

    /**
     * 放送局ロゴ画像を取得する
     * @param channelId: apid.ChannelId
     * @return Promise<Buffer>
     */
    public getLogoImage(channelId: apid.ChannelId): Promise<Buffer> {
        return this.inner.getLogoImage(channelId);
    }
}
