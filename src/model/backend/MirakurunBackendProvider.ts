import { inject, injectable } from 'inversify';
import type * as http from 'http';
import IConfiguration from '../IConfiguration';
import IMirakurunClientModel from '../IMirakurunClientModel';
import IBackendProvider, {
    BackendCapabilities,
    BackendChannelStreamRequest,
    BackendKind,
    BackendProgramStreamRequest,
    BackendProgramsQuery,
    BackendServiceStreamRequest,
    BackendServicesQuery,
    DEFAULT_BACKEND_ID,
} from './IBackendProvider';
import type * as mapid from '../../../node_modules/mirakurun/api';
import type * as apid from '../../../api';

/**
 * 既存の Mirakurun クライアント (IMirakurunClientModel) を 1 つのバックエンドとして包む。
 *
 * 受信優先度は呼び出しごとに引数で渡し、共有の client.priority を書き換えない。
 * 以前の呼び出し側は client.priority へ代入してから呼んでいたため、同一プロセス内で
 * 並行する配信同士が互いの優先度を上書きしていた。
 */
@injectable()
export default class MirakurunBackendProvider implements IBackendProvider {
    private static readonly MIRAKURUN_KIND: BackendKind = 'mirakurun';
    private static readonly MIRAKC_KIND: BackendKind = 'mirakc';

    public readonly id: string = DEFAULT_BACKEND_ID;
    public readonly capabilities: BackendCapabilities = {
        live: true,
        record: true,
        epg: true,
        tuners: true,
        logo: true,
        // Mirakurun client に getChannelStream がある。mirakc 実機は未確認。
        channelStream: true,
    };

    private mirakurunClientModel: IMirakurunClientModel;
    private configuration: IConfiguration;

    constructor(
        @inject('IMirakurunClientModel') mirakurunClientModel: IMirakurunClientModel,
        @inject('IConfiguration') configuration: IConfiguration,
    ) {
        this.mirakurunClientModel = mirakurunClientModel;
        this.configuration = configuration;
    }

    /**
     * バックエンドの種類。config.tunerServerType が mirakc のときだけ 'mirakc'、それ以外は 'mirakurun'
     * @return BackendKind
     */
    public get kind(): BackendKind {
        return this.configuration.getConfig().tunerServerType === 'mirakc'
            ? MirakurunBackendProvider.MIRAKC_KIND
            : MirakurunBackendProvider.MIRAKURUN_KIND;
    }

    /**
     * サービスのストリームを取得する。priority は引数で渡す
     * @param req: BackendServiceStreamRequest
     * @return Promise<http.IncomingMessage>
     */
    public async getServiceStream(req: BackendServiceStreamRequest): Promise<http.IncomingMessage> {
        return await this.mirakurunClientModel.getClient().getServiceStream({
            id: req.channelId,
            decode: req.decode,
            priority: req.priority,
            signal: req.signal,
        });
    }

    /**
     * 番組単位のストリームを取得する。priority は引数で渡す
     * @param req: BackendProgramStreamRequest
     * @return Promise<http.IncomingMessage>
     */
    public async getProgramStream(req: BackendProgramStreamRequest): Promise<http.IncomingMessage> {
        return await this.mirakurunClientModel.getClient().getProgramStream({
            id: req.programId,
            decode: req.decode,
            priority: req.priority,
            signal: req.signal,
        });
    }

    /** 物理チャンネル全体のストリームを取得する (mirakc 実機での対応は未確認) */
    public async getChannelStream(req: BackendChannelStreamRequest): Promise<http.IncomingMessage> {
        return await this.mirakurunClientModel.getClient().getChannelStream({
            type: req.channelType as mapid.ChannelType,
            channel: req.channel,
            decode: req.decode,
            priority: req.priority,
            signal: req.signal,
        });
    }

    /**
     * 番組一覧を取得する
     * @param query: BackendProgramsQuery | undefined
     * @return Promise<mapid.Program[]>
     */
    public async getPrograms(query?: BackendProgramsQuery): Promise<mapid.Program[]> {
        return await this.mirakurunClientModel.getClient().getPrograms(query);
    }

    /**
     * サービス一覧を取得する
     * @param query: BackendServicesQuery | undefined
     * @return Promise<mapid.Service[]>
     */
    public async getServices(query?: BackendServicesQuery): Promise<mapid.Service[]> {
        return await this.mirakurunClientModel.getClient().getServices(query);
    }

    /**
     * チューナー一覧を取得する
     * @return Promise<mapid.TunerDevice[]>
     */
    public async getTuners(): Promise<mapid.TunerDevice[]> {
        return await this.mirakurunClientModel.getClient().getTuners();
    }

    /**
     * バックエンドの状態を取得する
     * @return Promise<mapid.Status>
     */
    public async getStatus(): Promise<mapid.Status> {
        return await this.mirakurunClientModel.getClient().getStatus();
    }

    /**
     * 放送局ロゴ画像を取得する
     * @param channelId: apid.ChannelId
     * @return Promise<Buffer>
     */
    public async getLogoImage(channelId: apid.ChannelId): Promise<Buffer> {
        return await this.mirakurunClientModel.getClient().getLogoImage(channelId);
    }
}
