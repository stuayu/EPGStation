import { inject, injectable } from 'inversify';
import * as apid from '../../../../../api';
import IRepositoryModel from '../IRepositoryModel';
import IRecordedApiModel, { ImportedItemsRequestOption, NextUpRequestOption, NextUpResponse } from './IRecordedApiModel';

@injectable()
export default class RecordedApiModel implements IRecordedApiModel {
    private repository: IRepositoryModel;

    constructor(@inject('IRepositoryModel') repository: IRepositoryModel) {
        this.repository = repository;
    }

    /**
     * 録画情報の取得
     * @param option: GetRecordedOption
     * @return Promise<apid.Records>
     */
    public async gets(option: apid.GetRecordedOption): Promise<apid.Records> {
        const result = await this.repository.get('/recorded', {
            params: option,
        });

        return result.data;
    }

    /**
     * 指定した recorded id の録画情報を取得する
     * @param recordedId: apid.RecordedId
     * @param isHalfWidth: boolean 半角で取得するか
     * @return Promise<apid.RecordedItem>
     */
    public async get(recordedId: apid.RecordedId, isHalfWidth: boolean): Promise<apid.RecordedItem> {
        const result = await this.repository.get(`/recorded/${recordedId.toString(10)}`, {
            params: {
                isHalfWidth: isHalfWidth,
            },
        });

        return result.data;
    }

    /** 録画セッションと接続試行を取得 */
    public async getRecordingSessions(recordedId: apid.RecordedId): Promise<apid.RecordingSessions> {
        const result = await this.repository.get(`/recorded/${recordedId.toString(10)}/recording-sessions`);
        return result.data;
    }

    /**
     * recorded の検索オプションリストを取得する
     * @return Promise<apid.RecordedSearchOptionList>
     */
    public async getSearchOptionList(): Promise<apid.RecordedSearchOptions> {
        const result = await this.repository.get('/recorded/options');

        return result.data;
    }

    /** 録画字幕を検索する */
    public async searchCaptions(keyword: string, recordedId?: apid.RecordedId): Promise<apid.CaptionSearchResult[]> {
        return (await this.repository.get('/recorded/captions', { params: { keyword, recordedId } })).data;
    }

    /**
     * 録画番組の削除
     * @param recordedId: RecordedId
     * @return Promise<void>
     */
    public async delete(recordedId: apid.RecordedId): Promise<void> {
        await this.repository.delete(`/recorded/${recordedId}`);
    }

    /**
     * エンコードの停止
     * @param recordedId: apid.RecordedId
     * @return Promise<void>
     */
    public async stopEncode(recordedId: apid.RecordedId): Promise<void> {
        await this.repository.delete(`/recorded/${recordedId}/encode`);
    }

    /**
     * 自動削除対象から除外
     * @param recordedId: apid.RecordedId
     * @return Promise<void>
     */
    public async protect(recordedId: apid.RecordedId): Promise<void> {
        await this.repository.put(`/recorded/${recordedId}/protect`);
    }

    /**
     * 自動削除対象に戻す
     * @param recordedId: apid.RecordedId
     * @return Promise<void>
     */
    public async unprotect(recordedId: apid.RecordedId): Promise<void> {
        await this.repository.put(`/recorded/${recordedId}/unprotect`);
    }

    /**
     * 録画番組情報を新規作成
     * @param option: apid.CreateNewRecordedOption
     * @return Promise<apid.RecordedId>
     */
    public async createNewRecorded(option: apid.CreateNewRecordedOption): Promise<apid.RecordedId> {
        const result = await this.repository.post('recorded', option);

        return result.data.recordedId;
    }

    /**
     * 録画クリーンアップの削除候補情報を取得する (実削除は行わない)
     * @return Promise<apid.RecordedCleanupInfo>
     */
    public async getCleanupInfo(): Promise<apid.RecordedCleanupInfo> {
        const result = await this.repository.get('/recorded/cleanup/info');

        return result.data;
    }

    /**
     * 録画のクリーンアップ
     * @param target: apid.RecordedCleanupTarget 省略時は 'all' (録画実ファイル + ドロップログファイル)
     * @return Promise<void>
     */
    public async cleanup(target?: apid.RecordedCleanupTarget): Promise<void> {
        await this.repository.post('/recorded/cleanup', {
            target: target,
        });
    }
    public async getNextUp(recordedId: apid.RecordedId, isHalfWidth: boolean, option?: NextUpRequestOption): Promise<NextUpResponse | null> {
        try {
            return (
                await this.repository.get(`/recorded/${recordedId}/next-up`, {
                    params: {
                        isHalfWidth,
                        limit: option?.limit,
                        offset: option?.offset,
                        target: option?.target,
                        sortOrder: option?.sortOrder,
                    },
                })
            ).data;
        } catch (error: any) {
            if (error?.response?.status === 404) return null;
            throw error;
        }
    }

    /**
     * 外部録画ファイル取り込みディレクトリをスキャンする
     * @param option: apid.ImportScanOption
     * @return Promise<apid.ImportScanResult>
     */
    public async scanImportDirectory(option: apid.ImportScanOption): Promise<apid.ImportScanResult> {
        return (await this.repository.post('/recorded/import/scan', option)).data;
    }

    /**
     * 外部録画ファイル取り込みジョブを開始する
     * @param option: apid.ImportRegisterOption
     * @return Promise<apid.ImportJobStartResult>
     */
    public async startImportJob(option: apid.ImportRegisterOption): Promise<apid.ImportJobStartResult> {
        return (await this.repository.post('/recorded/import', option)).data;
    }

    /**
     * 取り込みジョブの進捗を取得する
     * @param jobId: string
     * @return Promise<apid.ImportJobStatus | null>
     */
    public async getImportJobStatus(jobId: string): Promise<apid.ImportJobStatus | null> {
        try {
            return (await this.repository.get(`/recorded/import/status/${jobId}`)).data;
        } catch (error: any) {
            if (error?.response?.status === 404) return null;
            throw error;
        }
    }

    /**
     * 取り込みフォルダーの自動監視の状況を取得する
     * @return Promise<apid.ImportWatchStatus>
     */
    public async getImportWatchStatus(): Promise<apid.ImportWatchStatus> {
        return (await this.repository.get('/recorded/import/watch')).data;
    }

    /**
     * 取り込みフォルダーを今すぐ再走査する
     * @return Promise<apid.ImportWatchScanResult>
     */
    public async scanImportWatch(): Promise<apid.ImportWatchScanResult> {
        return (await this.repository.post('/recorded/import/watch/scan')).data;
    }

    /**
     * 取り込み済みの外部ファイルの一覧を取得する
     * @param option: ImportedItemsRequestOption
     * @return Promise<apid.ImportedItems>
     */
    public async getImportedItems(option: ImportedItemsRequestOption = {}): Promise<apid.ImportedItems> {
        return (await this.repository.get('/recorded/import/items', { params: option })).data;
    }

    /**
     * 取り込みジョブの失敗ファイルを再実行する
     * @param jobId: string
     * @return Promise<apid.ImportJobStartResult | null>
     */
    public async retryImportJob(jobId: string): Promise<apid.ImportJobStartResult | null> {
        try {
            return (await this.repository.post(`/recorded/import/status/${jobId}/retry`)).data;
        } catch (error: any) {
            if (error?.response?.status === 404) return null;
            throw error;
        }
    }
}
