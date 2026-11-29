import { inject, injectable } from 'inversify';
import * as apid from '../../../../api';
import { readCookie } from '../../auth/SessionToken';
import { SESSION_COOKIE_NAME } from '../../auth/SessionCookie';
import IAuthModel from '../../auth/IAuthModel';
import { isFeatureEnabled } from '../../FeatureFlags';
import IConfiguration from '../../IConfiguration';
import IIPCClient from '../../ipc/IIPCClient';
import ISeriesCommentRepairApiModel from './ISeriesCommentRepairApiModel';

/**
 * 放送回コメントの修復の WebAPI 向けモデル。
 * 修復は録画の話数を書き換えるため、認証有効時はシステム管理者だけに許す
 * (ServiceServer の管理者接頭辞は AuthGuard に集約されているが、ここでも同じ判定を行う)
 */
@injectable()
export default class SeriesCommentRepairApiModel implements ISeriesCommentRepairApiModel {
    constructor(
        @inject('IConfiguration') private config: IConfiguration,
        @inject('IIPCClient') private ipc: IIPCClient,
        @inject('IAuthModel') private auth: IAuthModel,
    ) {}

    /**
     * 認証が有効なら、Cookie のセッションがシステム管理者であることを確かめる
     * @param cookieHeader: string | undefined
     * @return Promise<void>
     */
    public async assertAdmin(cookieHeader: string | undefined): Promise<void> {
        if (this.auth.isEnabled() === false) return;
        const payload = await this.auth.verify(readCookie(cookieHeader, SESSION_COOKIE_NAME));
        if (payload === null) throw new Error('Unauthorized');
        if (payload.role !== 'admin') throw new Error('Forbidden');
    }

    /**
     * 修復を開始する
     * @param option: apid.SeriesCommentRepairOption
     * @return Promise<apid.SeriesCommentRepairStatus>
     */
    public async start(option: apid.SeriesCommentRepairOption): Promise<apid.SeriesCommentRepairStatus> {
        this.enabled();
        return await this.ipc.series.startCommentRepair({
            dryRun: option.dryRun === true,
            seriesIds: Array.isArray(option.seriesIds) ? option.seriesIds : undefined,
            restart: option.restart === true,
        });
    }

    /**
     * 進捗・最新の実行結果・実行履歴を取得する
     * @return Promise<apid.SeriesCommentRepairStatus>
     */
    public async getStatus(): Promise<apid.SeriesCommentRepairStatus> {
        this.enabled();
        return await this.ipc.series.getCommentRepairStatus();
    }

    /**
     * 実行中の修復を中断する
     * @return Promise<void>
     */
    public async cancel(): Promise<void> {
        this.enabled();
        await this.ipc.series.cancelCommentRepair();
    }

    /**
     * 実行 1 回分の変更を変更前の状態へ戻す
     * @param runId: string
     * @return Promise<apid.SeriesCommentRepairRun>
     */
    public async rollback(runId: string): Promise<apid.SeriesCommentRepairRun> {
        this.enabled();
        return await this.ipc.series.rollbackCommentRepair(runId);
    }

    private enabled(): void {
        if (!isFeatureEnabled(this.config.getConfig(), 'seriesLibrary')) {
            throw new Error('SeriesLibraryFeatureIsDisabled');
        }
    }
}
