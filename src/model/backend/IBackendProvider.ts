import type * as http from 'http';
import type { Readable } from 'stream';
import type * as apid from '../../../api';
import type * as mapid from '../../../node_modules/mirakurun/api';
import type Mirakurun from 'mirakurun';

/** 既定バックエンドの id (既存の config.yml の mirakurunPath を指す) */
export const DEFAULT_BACKEND_ID = 'default';

/** バックエンドの種類。'mirakurun' / 'mirakc' 以外は段階 2 以降の追加実装で使う */
export type BackendKind = 'mirakurun' | 'mirakc' | 'edcb' | 'http-ts' | 'dlna-live';

/**
 * 取得の用途。候補の選択 (IBackendRouter) とログの分類に使い、バックエンドへは送らない。
 */
export type BackendPurpose = 'live' | 'record' | 'data-broadcasting';

/** バックエンドが提供できる機能。false の機能は呼び出し側から呼ばれない */
export interface BackendCapabilities {
    live: boolean;
    record: boolean;
    epg: boolean;
    tuners: boolean;
    logo: boolean;
    /** GET /channels/{type}/{channel}/stream 対応 */
    channelStream: boolean;
}

/** サービス (論理チャンネル) のストリーム取得要求 */
export interface BackendServiceStreamRequest {
    channelId: apid.ChannelId;
    /** 受信優先度。共有の client.priority は書き換えず、この値を要求ごとに渡す */
    priority: number;
    decode: boolean;
    signal?: AbortSignal;
    purpose: BackendPurpose;
}

/** 物理チャンネル単位のストリーム取得要求 */
export interface BackendChannelStreamRequest {
    channelType: apid.ChannelType;
    channel: string;
    priority: number;
    decode: boolean;
    signal?: AbortSignal;
    purpose: BackendPurpose;
}

/** 番組単位のストリーム取得要求 */
export interface BackendProgramStreamRequest {
    programId: apid.ProgramId;
    /** 受信優先度。共有の client.priority は書き換えず、この値を要求ごとに渡す */
    priority: number;
    decode: boolean;
    signal?: AbortSignal;
    purpose: BackendPurpose;
}

export type BackendProgramsQuery = Parameters<Mirakurun['getPrograms']>[0];
export type BackendServicesQuery = Parameters<Mirakurun['getServices']>[0];

/**
 * 放送受信バックエンドの 1 インスタンス。
 * 段階 1 では既存の Mirakurun クライアントを包む MirakurunBackendProvider のみ存在する。
 */
export default interface IBackendProvider {
    readonly id: string;
    readonly kind: BackendKind;
    readonly capabilities: BackendCapabilities;

    /**
     * サービスのストリームを取得する
     * @param req: BackendServiceStreamRequest
     * @return Promise<http.IncomingMessage | Readable> 放送 TS の stream
     */
    getServiceStream(req: BackendServiceStreamRequest): Promise<http.IncomingMessage | Readable>;

    /**
     * 番組単位のストリームを取得する
     * @param req: BackendProgramStreamRequest
     * @return Promise<http.IncomingMessage | Readable> 放送 TS の stream
     */
    getProgramStream(req: BackendProgramStreamRequest): Promise<http.IncomingMessage | Readable>;

    getChannelStream(req: BackendChannelStreamRequest): Promise<http.IncomingMessage | Readable>;

    /**
     * 番組一覧を取得する
     * @param query: BackendProgramsQuery | undefined
     * @return Promise<mapid.Program[]>
     */
    getPrograms(query?: BackendProgramsQuery): Promise<mapid.Program[]>;

    /**
     * サービス一覧を取得する
     * @param query: BackendServicesQuery | undefined
     * @return Promise<mapid.Service[]>
     */
    getServices(query?: BackendServicesQuery): Promise<mapid.Service[]>;

    /**
     * チューナー一覧を取得する
     * @return Promise<mapid.TunerDevice[]>
     */
    getTuners(): Promise<mapid.TunerDevice[]>;

    /**
     * バックエンドの状態を取得する
     * @return Promise<mapid.Status>
     */
    getStatus(): Promise<mapid.Status>;

    /**
     * 放送局ロゴ画像を取得する。Mirakurun の service item id と同じ式の channelId を渡す
     * @param channelId: apid.ChannelId
     * @return Promise<Buffer> PNG 画像
     */
    getLogoImage(channelId: apid.ChannelId): Promise<Buffer>;
}
