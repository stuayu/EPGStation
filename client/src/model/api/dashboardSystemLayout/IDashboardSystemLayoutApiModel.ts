import type { DashboardDevice, DashboardLayout } from '../../../../../src/shared/dashboard/DashboardLayoutTypes';
import { SystemDashboardState } from './DashboardSystemLayoutTypes';

/**
 * システム共通デフォルト (ホーム画面の標準レイアウト) の管理 API
 * すべて管理者限定。サーバー側で認可するため、呼び出し側の表示判定は補助にすぎない。
 */
export default interface IDashboardSystemLayoutApiModel {
    /** 公開版・下書き・公開履歴を取得する */
    get(): Promise<SystemDashboardState>;
    /**
     * 下書きを保存する (公開はしない)。baseRevision が古いと競合になる
     * @throws DashboardSystemLayoutConflictError 版が食い違うとき
     */
    saveDraft(layouts: Record<DashboardDevice, DashboardLayout>, baseRevision: number): Promise<SystemDashboardState>;
    /**
     * 下書きを公開する (原子的に行い、版・更新者・時刻を履歴へ残す)
     * @throws DashboardSystemLayoutConflictError 版が食い違うとき
     */
    publish(baseRevision: number): Promise<SystemDashboardState>;
    /**
     * 過去の公開版を下書きへ複製して公開し直す (履歴は追記のみ)
     * @throws DashboardSystemLayoutConflictError 版が食い違うとき
     */
    rollback(historyId: number, baseRevision: number): Promise<SystemDashboardState>;
}
