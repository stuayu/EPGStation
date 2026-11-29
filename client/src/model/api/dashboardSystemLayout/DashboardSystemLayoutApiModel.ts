import { inject, injectable } from 'inversify';
import type { DashboardDevice, DashboardLayout } from '../../../../../src/shared/dashboard/DashboardLayoutTypes';
import IRepositoryModel from '../IRepositoryModel';
import IDashboardSystemLayoutApiModel from './IDashboardSystemLayoutApiModel';
import { DashboardSystemLayoutConflictError, SystemDashboardState } from './DashboardSystemLayoutTypes';

@injectable()
export default class DashboardSystemLayoutApiModel implements IDashboardSystemLayoutApiModel {
    private repository: IRepositoryModel;

    constructor(@inject('IRepositoryModel') repository: IRepositoryModel) {
        this.repository = repository;
    }

    /**
     * 公開版・下書き・履歴を取得する
     */
    public async get(): Promise<SystemDashboardState> {
        const result = await this.repository.get('/dashboard/layouts/system');

        return result.data;
    }

    /**
     * 下書きを保存する (公開はしない)
     * @param layouts: 端末ごとの全レイアウト
     * @param baseRevision: 読み込んだ下書きの版
     */
    public async saveDraft(layouts: Record<DashboardDevice, DashboardLayout>, baseRevision: number): Promise<SystemDashboardState> {
        return this.send(() => this.repository.put('/dashboard/layouts/system/draft', { layouts, baseRevision }));
    }

    /**
     * 下書きを公開する
     * @param baseRevision: 読み込んだ下書きの版
     */
    public async publish(baseRevision: number): Promise<SystemDashboardState> {
        return this.send(() => this.repository.post('/dashboard/layouts/system/publish', { baseRevision }));
    }

    /**
     * 過去の公開版を復元 (下書きへ複製して公開)
     * @param historyId: 復元する履歴 id
     * @param baseRevision: 読み込んだ下書きの版
     */
    public async rollback(historyId: number, baseRevision: number): Promise<SystemDashboardState> {
        return this.send(() => this.repository.post('/dashboard/layouts/system/rollback', { historyId, baseRevision }));
    }

    /**
     * 変更系の要求を送り、409 は最新状態を載せた競合エラーへ変換する
     */
    private async send(request: () => Promise<{ data: SystemDashboardState }>): Promise<SystemDashboardState> {
        try {
            const result = await request();
            return result.data;
        } catch (err) {
            const status = (err as { response?: { status?: number; data?: unknown } }).response;
            if (status?.status === 409) {
                const latest = status.data as SystemDashboardState | undefined;
                throw new DashboardSystemLayoutConflictError(latest ?? null);
            }
            throw err;
        }
    }
}
