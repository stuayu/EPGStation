import { inject, injectable } from 'inversify';
import * as apid from '../../../../../api';
import IRepositoryModel from '../IRepositoryModel';
import IToruApiModel from './IToruApiModel';
import {
    ToruConnectionTestRequest,
    ToruConnectionTestResponse,
    ToruCountsResponse,
    ToruRankingQuery,
    ToruRankingResponse,
    ToruRefreshResponse,
    ToruStatusResponse,
} from './ToruTypes';

@injectable()
export default class ToruApiModel implements IToruApiModel {
    /** 1 回の問い合わせに載せる番組 ID の上限 (URL 長の安全側) */
    public static readonly MAX_IDS_PER_REQUEST = 200;

    private repository: IRepositoryModel;

    constructor(@inject('IRepositoryModel') repository: IRepositoryModel) {
        this.repository = repository;
    }

    /**
     * 番組 ID のトル数を取得する。ID が多い場合は呼び出し側で分割すること
     * @param programIds: apid.ProgramId[]
     * @param regionId: number 地域 (省略可)
     * @return Promise<ToruCountsResponse>
     */
    public async getCounts(programIds: apid.ProgramId[], regionId?: number): Promise<ToruCountsResponse> {
        const params: { [key: string]: string | number } = { programIds: programIds.join(',') };
        if (typeof regionId === 'number') {
            params.regionId = regionId;
        }
        const result = await this.repository.get('/schedules/toru-counts', { params });

        return result.data;
    }

    /**
     * 人気番組ランキングを取得する
     * @param query: ToruRankingQuery
     * @return Promise<ToruRankingResponse>
     */
    public async getRanking(query: ToruRankingQuery): Promise<ToruRankingResponse> {
        const result = await this.repository.get('/schedules/toru-ranking', { params: query });

        return result.data;
    }

    /**
     * トル数機能の状態を取得する
     * @return Promise<ToruStatusResponse>
     */
    public async getStatus(): Promise<ToruStatusResponse> {
        const result = await this.repository.get('/schedules/toru-status');

        return result.data;
    }

    /**
     * 手動更新 (管理者のみ)
     * @return Promise<ToruRefreshResponse>
     */
    public async refresh(): Promise<ToruRefreshResponse> {
        const result = await this.repository.post('/schedules/toru-refresh');

        return result.data;
    }

    /**
     * 入力中の認証情報で接続を試す (管理者のみ。保存はしない)
     * @param body 未送信・伏せ字の項目は保存済みの値で補われる
     * @return Promise<ToruConnectionTestResponse>
     */
    public async testConnection(body: ToruConnectionTestRequest): Promise<ToruConnectionTestResponse> {
        const result = await this.repository.post('/schedules/toru-test', body);

        return result.data;
    }
}
