/** ダッシュボード設定のサーバー側検証と改訂管理に使う小さな純粋関数群。 */
import { DASHBOARD_DEVICES } from '../../../shared/dashboard/DashboardLayoutTypes';
import type {
    DashboardDevice,
    DashboardLayout as DashboardLayoutLike,
} from '../../../shared/dashboard/DashboardLayoutTypes';
import { validateDashboardLayout as validateSharedDashboardLayout } from '../../../shared/dashboard/DashboardLayoutValidation';

export { DASHBOARD_DEVICES };
export type { DashboardDevice };

export interface DashboardLayoutDefaultsLike {
    schemaVersion: number;
    revision: number;
    layouts: Record<DashboardDevice, DashboardLayoutLike>;
    updatedAt: number;
    updatedBy: number | null;
}

export interface DashboardDefaultsStateLike {
    published: DashboardLayoutDefaultsLike;
    draft: DashboardLayoutDefaultsLike;
    history: Array<DashboardLayoutDefaultsLike & { id: number }>;
}

export interface DashboardPersonalEntryLike {
    mode: 'inherit' | 'custom';
    layout: DashboardLayoutLike | null;
    revision: number;
}

export interface DashboardLayoutConflictLike {
    kind: 'conflict';
    device: DashboardDevice;
    local: DashboardPersonalEntryLike;
    server: DashboardPersonalEntryLike;
}

/** 端末ごとの revision を見て独立した変更だけを合成する。 */
export function mergeDashboardPersonalLayouts(
    server: Record<DashboardDevice, DashboardPersonalEntryLike>,
    local: Record<DashboardDevice, DashboardPersonalEntryLike>,
): Record<DashboardDevice, DashboardPersonalEntryLike> {
    const result = {} as Record<DashboardDevice, DashboardPersonalEntryLike>;
    for (const device of DASHBOARD_DEVICES) {
        const remoteEntry = server[device];
        const localEntry = local[device];
        // 同じ revision の場合、ローカル側が明示した custom は未送信編集として保持する。
        // サーバーに新しい revision がある場合は、競合 UI で決定するまで別関数で保持する。
        result[device] =
            localEntry.mode === 'custom' && localEntry.revision >= remoteEntry.revision
                ? clone(localEntry)
                : clone(remoteEntry);
    }
    return result;
}

/** 同じ端末で revision が進んでいた場合、両方の候補を破棄せず返す。 */
export function resolveDashboardLayoutConflict(
    device: DashboardDevice,
    local: DashboardPersonalEntryLike,
    server: DashboardPersonalEntryLike,
): DashboardLayoutConflictLike | { kind: 'resolved'; value: DashboardPersonalEntryLike } {
    if (local.revision !== server.revision && local.mode === 'custom' && server.mode === 'custom') {
        return { kind: 'conflict', device, local: clone(local), server: clone(server) };
    }
    return { kind: 'resolved', value: clone(local.revision >= server.revision ? local : server) };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && Array.isArray(value) === false;

/** 1台分のレイアウトを検証する。widgetSettingsValidator は registry の固有設定検証を差し込む。 */
export function validateDashboardLayout(
    value: unknown,
    device: DashboardDevice,
    allowedWidgetTypes?: ReadonlySet<string>,
    widgetSettingsValidator?: (type: string, settings: Record<string, unknown>) => boolean,
): asserts value is DashboardLayoutLike {
    const result = validateSharedDashboardLayout(value);
    if (result.layout === null) throw new Error(`DashboardLayoutInvalid:${device}:${result.errors.join('; ')}`);
    if (
        allowedWidgetTypes !== undefined &&
        result.layout.widgets.some(widget => allowedWidgetTypes.has(widget.type) === false)
    ) {
        throw new Error(`DashboardLayoutInvalid:${device}:unknown widget type`);
    }
    if (
        widgetSettingsValidator !== undefined &&
        result.layout.widgets.some(widget => widgetSettingsValidator(widget.type, widget.settings) === false)
    ) {
        throw new Error(`DashboardLayoutInvalid:${device}:invalid widget settings`);
    }
    if (isRecord(value) && result.migrated) Object.assign(value, result.layout);
}

/** 3端末分を全て検証する。 */
export function validateDashboardLayouts(
    layouts: unknown,
    allowedWidgetTypes?: ReadonlySet<string>,
): asserts layouts is Record<DashboardDevice, DashboardLayoutLike> {
    if (!isRecord(layouts) || Object.keys(layouts).length !== DASHBOARD_DEVICES.length) {
        throw new Error('DashboardLayoutsInvalid:expected three devices');
    }
    for (const device of DASHBOARD_DEVICES) validateDashboardLayout(layouts[device], device, allowedWidgetTypes);
}

/** app_setting.dashboard.systemLayouts の永続化境界を検証する。 */
export function validateDashboardDefaultsState(value: unknown): asserts value is DashboardDefaultsStateLike {
    if (!isRecord(value) || !isRecord(value.published) || !isRecord(value.draft) || !Array.isArray(value.history)) {
        throw new Error('DashboardDefaultsInvalid:expected published, draft and history');
    }
    const validateVersion = (version: Record<string, unknown>, path: string): void => {
        if (
            version.schemaVersion !== 1 ||
            !Number.isSafeInteger(version.revision) ||
            (version.revision as number) < 0 ||
            !Number.isSafeInteger(version.updatedAt) ||
            (version.updatedAt as number) < 0 ||
            !(
                version.updatedBy === null ||
                (Number.isSafeInteger(version.updatedBy) && (version.updatedBy as number) >= 0)
            )
        ) {
            throw new Error(`DashboardDefaultsInvalid:${path}:invalid metadata`);
        }
        validateDashboardLayouts(version.layouts);
    };
    validateVersion(value.published, 'published');
    validateVersion(value.draft, 'draft');
    if (value.history.length > 20) throw new Error('DashboardDefaultsInvalid:history exceeds limit');
    const ids = new Set<number>();
    for (const [index, row] of value.history.entries()) {
        if (!isRecord(row) || !Number.isSafeInteger(row.id) || (row.id as number) < 1 || ids.has(row.id as number)) {
            throw new Error(`DashboardDefaultsInvalid:history[${index}].id invalid`);
        }
        ids.add(row.id as number);
        validateVersion(row, `history[${index}]`);
    }
}

/** 管理者の下書き保存。revision が一致しない場合は共有設定を変更せず競合を返す。 */
export function saveDashboardDefaultsDraft(
    state: DashboardDefaultsStateLike,
    layouts: Record<DashboardDevice, DashboardLayoutLike>,
    baseRevision: number,
    updatedAt: number,
    updatedBy: number | null,
): DashboardDefaultsStateLike {
    if (state.draft.revision !== baseRevision) throw new Error('DashboardDefaultsConflict');
    validateDashboardLayouts(layouts);
    return {
        ...state,
        draft: { schemaVersion: 1, revision: state.draft.revision + 1, layouts: clone(layouts), updatedAt, updatedBy },
    };
}

/** 公開は最新下書きの原子的な置き換えとして表現し、公開済みを履歴へ残す。 */
export function publishDashboardDefaults(
    state: DashboardDefaultsStateLike,
    baseRevision: number,
    updatedAt: number,
    updatedBy: number | null,
): DashboardDefaultsStateLike {
    if (state.draft.revision !== baseRevision || state.draft.revision <= state.published.revision)
        throw new Error('DashboardDefaultsConflict');
    validateDashboardLayouts(state.draft.layouts);
    const published = { ...clone(state.draft), revision: state.draft.revision, updatedAt, updatedBy };
    return {
        published,
        draft: clone(published),
        history: [
            ...state.history,
            { ...clone(state.published), id: state.history.reduce((max, item) => Math.max(max, item.id), 0) + 1 },
        ].slice(-20),
    };
}

/** 履歴は上書きせず、選択版を新しい公開版として積む。 */
export function rollbackDashboardDefaults(
    state: DashboardDefaultsStateLike,
    historyId: number,
    baseRevision: number,
    updatedAt: number,
    updatedBy: number | null,
): DashboardDefaultsStateLike {
    if (state.draft.revision !== baseRevision) throw new Error('DashboardDefaultsConflict');
    const target = state.history.find(item => item.id === historyId);
    if (target === undefined) throw new Error('DashboardDefaultsHistoryNotFound');
    validateDashboardLayouts(target.layouts);
    const restored = {
        schemaVersion: 1,
        revision: Math.max(state.published.revision, state.draft.revision) + 1,
        layouts: clone(target.layouts),
        updatedAt,
        updatedBy,
    };
    return {
        published: restored,
        draft: clone(restored),
        history: [
            ...state.history,
            { ...clone(state.published), id: state.history.reduce((max, item) => Math.max(max, item.id), 0) + 1 },
        ].slice(-20),
    };
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
