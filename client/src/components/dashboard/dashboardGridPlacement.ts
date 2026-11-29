/**
 * ダッシュボードのグリッド配置の純粋関数 (import なし・Node から直接検証できる)
 *
 * 端末区分ごとの列数 (desktop 12 / tablet 8 / mobile 4) に合わせて配置を収める。
 * 保存済みの配置は書き換えず、表示時だけ列の範囲へ寄せる (別端末の保存値を壊さないため)。
 */

export type DashboardGridDevice = 'desktop' | 'tablet' | 'mobile';

export const DASHBOARD_GRID_COLUMNS: { [D in DashboardGridDevice]: number } = {
    desktop: 12,
    tablet: 8,
    mobile: 4,
};

/**
 * 保存済みの 1 配置 (type・settings は未検証の値として受ける。type は DashboardWidget.type と同じ)
 */
export interface DashboardWidgetPlacement {
    id: string;
    type: string;
    x: number;
    y: number;
    w: number;
    h: number;
    settings: unknown;
    /** 閲覧画面では描かない (ビルダーでは編集対象として残す) */
    hidden?: boolean;
}

export interface GridPlacementInput {
    x: number;
    y: number;
    w: number;
    h: number;
}

export interface GridPlacement {
    /** CSS grid-column の開始線 (1 始まり) */
    column: number;
    /** 占有する列数 */
    columnSpan: number;
    /** CSS grid-row の開始線 (1 始まり) */
    row: number;
    /** 占有する行数 */
    rowSpan: number;
}

function toInt(value: number, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback;
}

/**
 * 配置を列数の範囲へ収める。幅は 1 以上 columns 以下、x は右端を越えないように寄せる。
 * 高さは 1 以上。数値でない値は 0 (x, y) / 1 (w, h) として扱う。
 * @param input: 保存値の配置
 * @param columns: 端末の列数
 * @return CSS grid の配置
 */
export function toGridPlacement(input: GridPlacementInput, columns: number): GridPlacement {
    const cols = Math.max(1, Math.trunc(columns));
    const columnSpan = Math.min(cols, Math.max(1, toInt(input.w, 1)));
    const x = Math.min(cols - columnSpan, Math.max(0, toInt(input.x, 0)));
    const rowSpan = Math.max(1, toInt(input.h, 1));
    const y = Math.max(0, toInt(input.y, 0));

    return {
        column: x + 1,
        columnSpan,
        row: y + 1,
        rowSpan,
    };
}

/**
 * 画面幅から端末区分を決める (User-Agent では判定しない)。
 * desktop: 1200px 以上 / tablet: 768〜1199px / mobile: 768px 未満
 * @param width: 利用可能なコンテンツ幅 (CSS px)
 */
export function resolveDashboardDevice(width: number): DashboardGridDevice {
    if (Number.isFinite(width) === false) {
        return 'mobile';
    }
    if (width >= DASHBOARD_BREAKPOINT.desktop) {
        return 'desktop';
    }
    if (width >= DASHBOARD_BREAKPOINT.tablet) {
        return 'tablet';
    }

    return 'mobile';
}

export const DASHBOARD_BREAKPOINT = {
    desktop: 1200,
    tablet: 768,
};
