import { inject, injectable } from 'inversify';
import { isFeatureEnabled } from '../../FeatureFlags';
import IConfiguration from '../../IConfiguration';
import IIPCClient from '../../ipc/IIPCClient';
import ISeriesQualityInspectionApiModel, {
    SeriesQualityInspectionOption,
    SeriesQualityInspectionStatus,
} from './ISeriesQualityInspectionApiModel';

@injectable()
export default class SeriesQualityInspectionApiModel implements ISeriesQualityInspectionApiModel {
    constructor(
        @inject('IConfiguration') private config: IConfiguration,
        @inject('IIPCClient') private ipc: IIPCClient,
    ) {}

    /**
     * 録画品質の自動検査を開始する。対象の指定は Operator 側で検証する
     * @param option: SeriesQualityInspectionOption
     * @return Promise<SeriesQualityInspectionStatus>
     */
    public async start(option: SeriesQualityInspectionOption): Promise<SeriesQualityInspectionStatus> {
        this.enabled();
        return await this.ipc.series.startQualityInspection({
            scope: option.scope,
            seriesIds: Array.isArray(option.seriesIds) ? option.seriesIds : undefined,
            recordedIds: Array.isArray(option.recordedIds) ? option.recordedIds : undefined,
        });
    }

    /**
     * 進捗と直近の実行結果を返す
     * @return Promise<SeriesQualityInspectionStatus>
     */
    public async getStatus(): Promise<SeriesQualityInspectionStatus> {
        this.enabled();
        return await this.ipc.series.getQualityInspectionStatus();
    }

    /**
     * 実行中の検査を止める
     * @return Promise<void>
     */
    public async cancel(): Promise<void> {
        this.enabled();
        await this.ipc.series.cancelQualityInspection();
    }

    /**
     * シリーズ機能が無効なら業務エラーを投げる
     */
    private enabled(): void {
        if (!isFeatureEnabled(this.config.getConfig(), 'seriesLibrary')) {
            throw new Error('SeriesLibraryFeatureIsDisabled');
        }
    }
}
