import { inject, injectable } from 'inversify';
import { isFeatureEnabled } from '../../FeatureFlags';
import IConfiguration from '../../IConfiguration';
import IIPCClient from '../../ipc/IIPCClient';
import ISeriesRepairApiModel, { SeriesRepairOption, SeriesRepairStatus } from './ISeriesRepairApiModel';

@injectable()
export default class SeriesRepairApiModel implements ISeriesRepairApiModel {
    constructor(
        @inject('IConfiguration') private config: IConfiguration,
        @inject('IIPCClient') private ipc: IIPCClient,
    ) {}

    /**
     * 自動メタデータ修復を開始する。対象の指定 (scope / seriesIds / recordedIds) は Operator 側で検証する
     * @param option: SeriesRepairOption
     * @return Promise<SeriesRepairStatus>
     */
    public async start(option: SeriesRepairOption): Promise<SeriesRepairStatus> {
        this.enabled();
        return await this.ipc.series.startRepair({
            scope: option.scope,
            seriesIds: Array.isArray(option.seriesIds) ? option.seriesIds : undefined,
            recordedIds: Array.isArray(option.recordedIds) ? option.recordedIds : undefined,
        });
    }

    /**
     * 進捗と直近の実行結果を返す
     * @return Promise<SeriesRepairStatus>
     */
    public async getStatus(): Promise<SeriesRepairStatus> {
        this.enabled();
        return await this.ipc.series.getRepairStatus();
    }

    /**
     * 実行中の修復を止める
     * @return Promise<void>
     */
    public async cancel(): Promise<void> {
        this.enabled();
        await this.ipc.series.cancelRepair();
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
