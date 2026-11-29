/**
 * ダッシュボードビルダーのレイアウト編集を行う純粋関数群。
 * DOM・Vue・GridStack に依存しないため、UI から切り離して検証できる。
 * 引数は変更せず、新しいオブジェクトを返す。
 */
import {
    DASHBOARD_MAX_WIDGETS,
    getDashboardWidgetDefinition,
    type DashboardDevice,
    type DashboardLayout,
    type DashboardWidget,
    type DashboardWidgetDefinition,
    type WidgetSettings,
} from './DashboardBuilderTypes';

/** 端末ごとの列数 (desktop 12 / tablet 8 / mobile 4) */
export const DASHBOARD_COLUMN_COUNT: Readonly<Record<DashboardDevice, number>> = Object.freeze({
    desktop: 12,
    tablet: 8,
    mobile: 4,
});

/** 1 行の高さ (px)。通常表示 (CSS Grid) と編集表示 (GridStack) で同じ値を使う */
export const DASHBOARD_CELL_HEIGHT_PX = 88;

/** 端末ごとの編集対象レイアウト */
export type DashboardLayouts = Record<DashboardDevice, DashboardLayout>;

export interface DashboardRect {
    x: number;
    y: number;
    w: number;
    h: number;
}

export type DashboardEditErrorReason = 'not-found' | 'single-instance' | 'unknown-type' | 'limit-reached';

export type DashboardEditResult =
    | { ok: true; layout: DashboardLayout; widgetId: string | null }
    | { ok: false; reason: DashboardEditErrorReason };

/** 編集操作の失敗理由を利用者向けの文言へ変換する */
export function describeEditError(reason: DashboardEditErrorReason): string {
    switch (reason) {
        case 'not-found':
            return '対象のウィジェットが見つかりません';
        case 'single-instance':
            return 'このウィジェットは 1 つだけ配置できます';
        case 'unknown-type':
            return 'この種類のウィジェットは利用できません';
        case 'limit-reached':
            return `ウィジェットは ${DASHBOARD_MAX_WIDGETS} 件まで配置できます`;
    }
}

const clampInteger = (value: number, min: number, max: number): number => {
    const v = Number.isFinite(value) ? Math.trunc(value) : min;
    return Math.min(max, Math.max(min, v));
};

/**
 * 端末の列数と、ウィジェット定義の端末別サイズ制限から、指定されたサイズの許容範囲を求める
 * @param definition ウィジェット定義。未知の種別は undefined (列数の範囲だけで制限する)
 * @param device 端末区分
 */
export function getSizeLimits(
    definition: DashboardWidgetDefinition | undefined,
    device: DashboardDevice,
): { minW: number; maxW: number; minH: number; maxH: number } {
    const columns = DASHBOARD_COLUMN_COUNT[device];
    const min = definition?.minSize[device] ?? { w: 1, h: 1 };
    const max = definition?.maxSize[device] ?? { w: columns, h: 12 };
    const minW = Math.max(1, Math.min(min.w, columns));
    const maxW = Math.max(minW, Math.min(max.w, columns));
    const minH = Math.max(1, min.h);
    const maxH = Math.max(minH, max.h);
    return { minW, maxW, minH, maxH };
}

/**
 * 矩形を列数と端末別サイズ制限の範囲に収める (x + w は列数以内、y は 0 以上)
 * @param rect 収めたい矩形
 * @param definition ウィジェット定義
 * @param device 端末区分
 */
export function clampRect(
    rect: DashboardRect,
    definition: DashboardWidgetDefinition | undefined,
    device: DashboardDevice,
): DashboardRect {
    const columns = DASHBOARD_COLUMN_COUNT[device];
    const limits = getSizeLimits(definition, device);
    const w = clampInteger(rect.w, limits.minW, limits.maxW);
    const h = clampInteger(rect.h, limits.minH, limits.maxH);
    const x = clampInteger(rect.x, 0, columns - w);
    const y = clampInteger(rect.y, 0, Number.MAX_SAFE_INTEGER);
    return { x, y, w, h };
}

/** 2 つの矩形が重なるか */
export function rectsOverlap(a: DashboardRect, b: DashboardRect): boolean {
    return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

const rectOf = (widget: DashboardWidget): DashboardRect => ({ x: widget.x, y: widget.y, w: widget.w, h: widget.h });

/** 配置済みウィジェットの最下段 (次の行) */
export function getBottomRow(widgets: readonly DashboardWidget[]): number {
    return widgets.reduce((bottom, widget) => Math.max(bottom, widget.y + widget.h), 0);
}

/**
 * 重なりを解消する。pinnedId のウィジェットは動かさず、他のウィジェットを下へ押し下げる
 * (GridStack の既定の押し下げと同じ考え方)。元の配列順は保つ。
 * @param widgets 配置済みウィジェット (列数内に収まっていること)
 * @param pinnedId 位置を固定するウィジェット。null なら全件を上から詰め直す
 */
export function settleWidgets(widgets: readonly DashboardWidget[], pinnedId: string | null): DashboardWidget[] {
    const placed: DashboardRect[] = [];
    const newY = new Map<string, number>();

    const pinned = pinnedId === null ? undefined : widgets.find(widget => widget.id === pinnedId);
    if (pinned) {
        placed.push(rectOf(pinned));
        newY.set(pinned.id, pinned.y);
    }

    const rest = widgets
        .filter(widget => widget.id !== pinnedId)
        .sort((a, b) => a.y - b.y || a.x - b.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const widget of rest) {
        let y = pinnedId === null ? 0 : widget.y;
        while (placed.some(other => rectsOverlap(other, { x: widget.x, y, w: widget.w, h: widget.h }))) {
            y++;
        }
        placed.push({ x: widget.x, y, w: widget.w, h: widget.h });
        newY.set(widget.id, y);
    }

    return widgets.map(widget => ({ ...widget, y: newY.get(widget.id) ?? widget.y }));
}

const createWidgetId = (type: string): string => {
    // 非 HTTPS (LAN の http) では crypto.randomUUID が使えないため乱数で作る
    const random = Math.random().toString(36).slice(2, 10);
    return `${type}-${Date.now().toString(36)}-${random}`;
};

const copySettings = (settings: WidgetSettings): WidgetSettings => JSON.parse(JSON.stringify(settings)) as WidgetSettings;

const findWidget = (layout: DashboardLayout, id: string): DashboardWidget | undefined => layout.widgets.find(widget => widget.id === id);

/**
 * ウィジェットを追加する。placement を省略すると最下段の左端へ置く。
 * 重なるウィジェットは下へ押し下げる。
 */
export function addWidget(
    layout: DashboardLayout,
    type: string,
    device: DashboardDevice,
    placement?: { x: number; y: number },
): DashboardEditResult {
    const definition = getDashboardWidgetDefinition(type);
    if (!definition) {
        return { ok: false, reason: 'unknown-type' };
    }
    if (layout.widgets.length >= DASHBOARD_MAX_WIDGETS) {
        return { ok: false, reason: 'limit-reached' };
    }
    if (!definition.multiple && layout.widgets.some(widget => widget.type === type)) {
        return { ok: false, reason: 'single-instance' };
    }

    const size = clampRect({ x: 0, y: 0, w: definition.defaultSize[device].w, h: definition.defaultSize[device].h }, definition, device);
    const origin = placement ?? { x: 0, y: getBottomRow(layout.widgets) };
    const rect = clampRect({ x: origin.x, y: origin.y, w: size.w, h: size.h }, definition, device);
    const id = createWidgetId(type);
    const widget: DashboardWidget = {
        id,
        type,
        ...rect,
        settings: copySettings(definition.defaultSettings),
        settingsSchemaVersion: definition.settingsSchemaVersion,
    };

    return {
        ok: true,
        layout: { ...layout, widgets: settleWidgets([...layout.widgets, widget], id) },
        widgetId: id,
    };
}

/**
 * ウィジェットを複製する。複製は最下段の左端へ置く (同じ位置へ置くと既存を押し出して分かりにくいため)。
 */
export function duplicateWidget(layout: DashboardLayout, id: string, device: DashboardDevice): DashboardEditResult {
    const source = findWidget(layout, id);
    if (!source) {
        return { ok: false, reason: 'not-found' };
    }
    const definition = getDashboardWidgetDefinition(source.type);
    if (definition && !definition.multiple) {
        return { ok: false, reason: 'single-instance' };
    }
    if (layout.widgets.length >= DASHBOARD_MAX_WIDGETS) {
        return { ok: false, reason: 'limit-reached' };
    }

    const rect = clampRect({ x: source.x, y: getBottomRow(layout.widgets), w: source.w, h: source.h }, definition, device);
    const widget: DashboardWidget = {
        ...source,
        id: createWidgetId(source.type),
        ...rect,
        settings: copySettings(source.settings),
    };
    return {
        ok: true,
        layout: { ...layout, widgets: settleWidgets([...layout.widgets, widget], widget.id) },
        widgetId: widget.id,
    };
}

/** ウィジェットを削除し、残りを上へ詰める */
export function removeWidget(layout: DashboardLayout, id: string): DashboardEditResult {
    if (!findWidget(layout, id)) {
        return { ok: false, reason: 'not-found' };
    }
    const remaining = layout.widgets.filter(widget => widget.id !== id);
    return { ok: true, layout: { ...layout, widgets: settleWidgets(remaining, null) }, widgetId: null };
}

/**
 * 指定した矩形へウィジェットを移動・リサイズする。サイズは定義の制限に収め、他のウィジェットは押し下げる。
 * @param patch 変更する項目のみ (省略した項目は現在値のまま)
 */
export function updateWidgetRect(
    layout: DashboardLayout,
    id: string,
    device: DashboardDevice,
    patch: Partial<DashboardRect>,
): DashboardEditResult {
    const target = findWidget(layout, id);
    if (!target) {
        return { ok: false, reason: 'not-found' };
    }
    const definition = getDashboardWidgetDefinition(target.type);
    const rect = clampRect({ ...rectOf(target), ...patch }, definition, device);
    const widgets = layout.widgets.map(widget => (widget.id === id ? { ...widget, ...rect } : widget));
    return { ok: true, layout: { ...layout, widgets: settleWidgets(widgets, id) }, widgetId: id };
}

/**
 * GridStack の操作結果 (全ウィジェットの矩形) を反映する。
 * GridStack 側で衝突解消済みの場合は押し下げを再計算しない (結果が変わらないため)。
 * 対象外の ID は無視する。
 */
export function applyGridRects(
    layout: DashboardLayout,
    device: DashboardDevice,
    rects: ReadonlyMap<string, DashboardRect>,
    pinnedId: string | null,
): DashboardLayout {
    const widgets = layout.widgets.map(widget => {
        const next = rects.get(widget.id);
        if (!next) {
            return widget;
        }
        const definition = getDashboardWidgetDefinition(widget.type);
        return { ...widget, ...clampRect(next, definition, device) };
    });
    return { ...layout, widgets: settleWidgets(widgets, pinnedId) };
}

/**
 * ウィジェットが非表示に設定されているか。非表示は保存値の `hidden` で持つ (未指定は表示)。
 * 型の追加前後で判定が揃うよう、読み取りはこの関数に集約する。
 */
export function isWidgetHidden(widget: DashboardWidget): boolean {
    return (widget as DashboardWidget & { hidden?: unknown }).hidden === true;
}

/** 非表示状態を切り替える。表示へ戻すときは項目ごと外して既定 (表示) に揃える */
export function setWidgetHidden(layout: DashboardLayout, id: string, hidden: boolean): DashboardEditResult {
    if (!findWidget(layout, id)) {
        return { ok: false, reason: 'not-found' };
    }
    const widgets = layout.widgets.map(widget => {
        if (widget.id !== id) {
            return widget;
        }
        const { hidden: _previous, ...rest } = widget as DashboardWidget & { hidden?: unknown };
        return (hidden ? { ...rest, hidden: true } : rest) as DashboardWidget;
    });
    return { ok: true, layout: { ...layout, widgets }, widgetId: id };
}

/**
 * カスタムタイトルを設定する。空文字は未指定に戻す (既定の表示名を使う)。
 */
export function setWidgetCustomTitle(layout: DashboardLayout, id: string, title: string): DashboardEditResult {
    const target = findWidget(layout, id);
    if (!target) {
        return { ok: false, reason: 'not-found' };
    }
    const trimmed = title.trim();
    const { customTitle: _previous, ...rest } = target.settings;
    const settings: WidgetSettings = trimmed === '' ? rest : { ...rest, customTitle: trimmed };
    return { ok: true, layout: replaceWidget(layout, id, { ...target, settings }), widgetId: id };
}

/** ウィジェット固有設定を置き換える */
export function setWidgetSettings(layout: DashboardLayout, id: string, settings: WidgetSettings): DashboardEditResult {
    const target = findWidget(layout, id);
    if (!target) {
        return { ok: false, reason: 'not-found' };
    }
    return { ok: true, layout: replaceWidget(layout, id, { ...target, settings: copySettings(settings) }), widgetId: id };
}

function replaceWidget(layout: DashboardLayout, id: string, widget: DashboardWidget): DashboardLayout {
    return { ...layout, widgets: layout.widgets.map(current => (current.id === id ? widget : current)) };
}

/**
 * 端末区分のレイアウトを別の端末区分へコピーする。
 * 列数が違うため、幅は移動先の列数と定義の制限へ収め、重なりは押し下げで解消する。
 * ウィジェットの種類は変えず、移動先で非対応のものも削除しない。
 */
export function copyDeviceLayout(
    layouts: DashboardLayouts,
    from: DashboardDevice,
    to: DashboardDevice,
): DashboardLayouts {
    if (from === to) {
        return layouts;
    }
    const source = layouts[from];
    const widgets = source.widgets.map(widget => {
        const definition = getDashboardWidgetDefinition(widget.type);
        return { ...widget, settings: copySettings(widget.settings), ...clampRect(rectOf(widget), definition, to) };
    });
    return {
        ...layouts,
        [to]: { ...layouts[to], widgets: settleWidgets(widgets, null) },
    };
}

/** 編集セッションの端末別レイアウトのうち、内容が変わった端末区分を返す */
export function getChangedDevices(
    before: DashboardLayouts,
    after: DashboardLayouts,
    devices: readonly DashboardDevice[],
): DashboardDevice[] {
    return devices.filter(device => JSON.stringify(before[device]) !== JSON.stringify(after[device]));
}

/** パレットからキャンバスへのドラッグで使う DataTransfer の型 */
export const PALETTE_DRAG_MIME = 'application/x-epgs-dashboard-widget';

/** 端末区分ごとの表示幅 (px)。PC は枠の幅に合わせ、タブレット・スマホは実寸の目安として使う */
export const DEVICE_FRAME_MAX_WIDTH_PX: Readonly<Record<DashboardDevice, number | null>> = Object.freeze({
    desktop: null,
    tablet: 768,
    mobile: 390,
});
