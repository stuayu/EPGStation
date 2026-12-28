/**
 * ダッシュボードウィジェットの設定スキーマ (純粋関数のみ・import なし)
 *
 * - 設定型はウィジェット種別ごとの discriminated union (kind で判別) にする。any は使わない。
 *   種別の識別子は src/shared/dashboard/DashboardLayoutTypes.ts の DASHBOARD_WIDGET_TYPES と一致させる。
 * - 項目定義 (WIDGET_SETTINGS_SCHEMA) から汎用設定フォーム (WidgetSettingsForm.vue) を組み立てる。
 * - normalizeWidgetSettings() は保存値・インポート値を検証して必ず有効な設定を返す (不正値は既定値へ戻す)。
 *   未知のキーは捨て、既知キーの型違い・範囲外は既定値へ寄せる。例外は投げない。
 *
 * import を持たないため Node (node --test) から直接読み込んで検証できる。
 */

/** 本体を実装済みのウィジェット種別 */
export type DashboardWidgetKind =
    | 'continueWatching'
    | 'featuredPrograms'
    | 'toruRanking'
    | 'recording'
    | 'recentRecordings'
    | 'reserves'
    | 'reserveConflicts'
    | 'storage'
    | 'missingEpisodes'
    | 'followedSeries'
    | 'section'
    | 'quickAccess'
    | 'systemStatus'
    | 'edcbActivity'
    | 'onAirPrograms'
    | 'upcomingPrograms'
    | 'savedSearches'
    | 'newPrograms'
    | 'viewRanking';

export const DASHBOARD_WIDGET_KINDS: readonly DashboardWidgetKind[] = [
    'continueWatching',
    'featuredPrograms',
    'toruRanking',
    'recording',
    'recentRecordings',
    'reserves',
    'reserveConflicts',
    'storage',
    'missingEpisodes',
    'followedSeries',
    'section',
    'quickAccess',
    'systemStatus',
    'edcbActivity',
    'onAirPrograms',
    'upcomingPrograms',
    'savedSearches',
    'newPrograms',
    'viewRanking',
];

export type ReserveFilterStatus = 'normal' | 'conflict' | 'skip' | 'overlap';
export type ChannelTypeFilter = 'all' | 'GR' | 'BS' | 'CS' | 'SKY' | 'NW' | 'BS4K' | 'CS4K';
export type QuickAccessTarget =
    | 'onair'
    | 'guide'
    | 'recording'
    | 'recorded'
    | 'reserves'
    | 'search'
    | 'rule'
    | 'watchHistory'
    | 'series'
    | 'encode'
    | 'storages'
    | 'settings';
export type SystemStatusItem = 'backend' | 'tuner' | 'encode';
export type SpacingSize = 'compact' | 'normal' | 'loose';

/** 全種別に共通の設定 (枠に出す見出し。空なら種別の既定名を使う) */
export interface WidgetCommonSettings {
    customTitle: string;
}

export interface ContinueWatchingSettings extends WidgetCommonSettings {
    kind: 'continueWatching';
    limit: number;
    thumbnailSize: 'small' | 'large';
}

export interface FeaturedProgramsSettings extends WidgetCommonSettings {
    kind: 'featuredPrograms';
    limit: number;
    hours: number;
}

export interface ToruRankingSettings extends WidgetCommonSettings {
    kind: 'toruRanking';
    limit: number;
    period: 'today' | 'tomorrow' | 'threeDays' | 'week';
    sort: 'popularity' | 'toru' | 'startAt';
    aggregateBroadcasts: boolean;
}

export interface FollowedSeriesSettings extends WidgetCommonSettings {
    kind: 'followedSeries';
    limit: number;
    seriesIds: number[];
}

export interface RecordingSettings extends WidgetCommonSettings {
    kind: 'recording';
    limit: number;
    showProgress: boolean;
}

export interface RecentRecordingsSettings extends WidgetCommonSettings {
    kind: 'recentRecordings';
    limit: number;
    /** ジャンル (ProgramGenreLv1)。-1 は全ジャンル */
    genre: number;
    /** 放送局 id。0 は全放送局 */
    channelId: number;
    displayStyle: 'card' | 'compact';
}

export interface ReservesSettings extends WidgetCommonSettings {
    kind: 'reserves';
    limit: number;
    /** 何日先までの予約を出すか */
    rangeDays: number;
    status: ReserveFilterStatus;
}

export interface ReserveConflictsSettings extends WidgetCommonSettings {
    kind: 'reserveConflicts';
    limit: number;
    /** 対象番組。all: すべて / rule: ルール予約のみ / manual: 手動予約のみ */
    target: 'all' | 'rule' | 'manual';
}

export interface StorageSettings extends WidgetCommonSettings {
    kind: 'storage';
    /** 0 は全ストレージ。1 以上は一覧の n 番目 (1 始まり) */
    targetIndex: number;
    displayStyle: 'bar' | 'text';
}

export interface MissingEpisodesSettings extends WidgetCommonSettings {
    kind: 'missingEpisodes';
    limit: number;
}

export interface NewProgramsSettings extends WidgetCommonSettings {
    kind: 'newPrograms';
    limit: number;
}

/** 視聴数ランキング: 録画ごとの視聴完了回数で並べる (誰が見たかは表示しない) */
export interface ViewRankingSettings extends WidgetCommonSettings {
    kind: 'viewRanking';
    limit: number;
}

export interface SectionSettings extends WidgetCommonSettings {
    kind: 'section';
    /** 見出しの文字列。空なら区切り線だけを出す */
    title: string;
    spacing: SpacingSize;
}

export interface QuickAccessSettings extends WidgetCommonSettings {
    kind: 'quickAccess';
    items: QuickAccessTarget[];
}

export interface SystemStatusSettings extends WidgetCommonSettings {
    kind: 'systemStatus';
    items: SystemStatusItem[];
}

export interface EdcbActivitySettings extends WidgetCommonSettings {
    kind: 'edcbActivity';
    /** 出す通知の件数 (予約情報の更新など目立たないものは除く) */
    limit: number;
}

export interface OnAirProgramsSettings extends WidgetCommonSettings {
    kind: 'onAirPrograms';
    limit: number;
    /** ジャンル (ProgramGenreLv1)。-1 は全ジャンル */
    genre: number;
    channelType: ChannelTypeFilter;
}

export interface UpcomingProgramsSettings extends WidgetCommonSettings {
    kind: 'upcomingPrograms';
    sortBy: 'toru' | 'startAt';
    limit: number;
    /** 何時間先までの番組を出すか */
    hours: number;
    genre: number;
    channelType: ChannelTypeFilter;
}

export interface SavedSearchesSettings extends WidgetCommonSettings {
    kind: 'savedSearches';
    limit: number;
    pinnedOnly: boolean;
}

export interface WidgetSettingsByKind {
    continueWatching: ContinueWatchingSettings;
    featuredPrograms: FeaturedProgramsSettings;
    toruRanking: ToruRankingSettings;
    recording: RecordingSettings;
    recentRecordings: RecentRecordingsSettings;
    reserves: ReservesSettings;
    reserveConflicts: ReserveConflictsSettings;
    storage: StorageSettings;
    missingEpisodes: MissingEpisodesSettings;
    followedSeries: FollowedSeriesSettings;
    section: SectionSettings;
    quickAccess: QuickAccessSettings;
    systemStatus: SystemStatusSettings;
    edcbActivity: EdcbActivitySettings;
    onAirPrograms: OnAirProgramsSettings;
    upcomingPrograms: UpcomingProgramsSettings;
    savedSearches: SavedSearchesSettings;
    newPrograms: NewProgramsSettings;
    viewRanking: ViewRankingSettings;
}

export type WidgetSettings = WidgetSettingsByKind[DashboardWidgetKind];

export interface WidgetSettingOption {
    value: string | number;
    title: string;
}

/** 汎用設定フォームが描く項目の定義 */
export type WidgetSettingField =
    | { key: string; label: string; type: 'number'; min: number; max: number }
    | { key: string; label: string; type: 'boolean' }
    | { key: string; label: string; type: 'text'; maxLength: number }
    | { key: string; label: string; type: 'select'; options: readonly WidgetSettingOption[] }
    | { key: string; label: string; type: 'multiselect'; options: readonly WidgetSettingOption[] };

/** ジャンル選択肢 (ARIB 第 1 階層)。-1 は「すべて」 */
const GENRE_OPTIONS: readonly WidgetSettingOption[] = [
    { value: -1, title: 'すべて' },
    { value: 0, title: 'ニュース・報道' },
    { value: 1, title: 'スポーツ' },
    { value: 2, title: '情報・ワイドショー' },
    { value: 3, title: 'ドラマ' },
    { value: 4, title: '音楽' },
    { value: 5, title: 'バラエティ' },
    { value: 6, title: '映画' },
    { value: 7, title: 'アニメ・特撮' },
    { value: 8, title: 'ドキュメンタリー・教養' },
    { value: 9, title: '劇場・公演' },
    { value: 10, title: '趣味・教育' },
    { value: 11, title: '福祉' },
    { value: 15, title: 'その他' },
];

const CHANNEL_TYPE_OPTIONS: readonly WidgetSettingOption[] = [
    { value: 'all', title: 'すべて' },
    { value: 'GR', title: '地上波' },
    { value: 'BS', title: 'BS' },
    { value: 'CS', title: 'CS' },
    { value: 'SKY', title: 'スカパー' },
    { value: 'NW', title: '県外地上波 (NW)' },
    { value: 'BS4K', title: 'BS4K' },
    { value: 'CS4K', title: 'CS4K' },
];

const UPCOMING_SORT_OPTIONS: readonly WidgetSettingOption[] = [
    { value: 'toru', title: 'トル数が多い順' },
    { value: 'startAt', title: '放送開始が早い順' },
];

const CONTINUE_THUMBNAIL_OPTIONS: readonly WidgetSettingOption[] = [
    { value: 'small', title: '小' },
    { value: 'large', title: '大' },
];

const RECORDED_DISPLAY_OPTIONS: readonly WidgetSettingOption[] = [
    { value: 'card', title: 'カード' },
    { value: 'compact', title: 'コンパクト' },
];

const RESERVE_STATUS_OPTIONS: readonly WidgetSettingOption[] = [
    { value: 'normal', title: '録画予定' },
    { value: 'conflict', title: '競合' },
    { value: 'skip', title: 'スキップ' },
    { value: 'overlap', title: '重複' },
];

const CONFLICT_TARGET_OPTIONS: readonly WidgetSettingOption[] = [
    { value: 'all', title: 'すべて' },
    { value: 'rule', title: 'ルール予約' },
    { value: 'manual', title: '手動予約' },
];

const STORAGE_DISPLAY_OPTIONS: readonly WidgetSettingOption[] = [
    { value: 'bar', title: 'バー' },
    { value: 'text', title: '文字' },
];

const SPACING_OPTIONS: readonly WidgetSettingOption[] = [
    { value: 'compact', title: '狭い' },
    { value: 'normal', title: '標準' },
    { value: 'loose', title: '広い' },
];

const QUICK_ACCESS_OPTIONS: readonly WidgetSettingOption[] = [
    { value: 'onair', title: '放映中' },
    { value: 'guide', title: '番組表' },
    { value: 'recording', title: '録画中' },
    { value: 'recorded', title: '録画済み' },
    { value: 'reserves', title: '予約' },
    { value: 'search', title: '番組検索' },
    { value: 'rule', title: 'ルール' },
    { value: 'watchHistory', title: '視聴履歴' },
    { value: 'series', title: 'シリーズ' },
    { value: 'encode', title: 'エンコード' },
    { value: 'storages', title: 'ストレージ' },
    { value: 'settings', title: '設定' },
];

const SYSTEM_STATUS_OPTIONS: readonly WidgetSettingOption[] = [
    { value: 'backend', title: 'バックエンド接続' },
    { value: 'tuner', title: 'チューナー' },
    { value: 'encode', title: 'エンコード' },
];

const LIMIT_FIELD = { key: 'limit', label: '件数', type: 'number', min: 1, max: 50 } as const;

/** 種別ごとの項目定義。項目の並びが設定フォームの並びになる */
export const WIDGET_SETTINGS_SCHEMA: { [K in DashboardWidgetKind]: readonly WidgetSettingField[] } = {
    continueWatching: [
        { ...LIMIT_FIELD, max: 20 },
        { key: 'thumbnailSize', label: 'サムネイルサイズ', type: 'select', options: CONTINUE_THUMBNAIL_OPTIONS },
    ],
    featuredPrograms: [LIMIT_FIELD, { key: 'hours', label: '対象期間 (時間)', type: 'number', min: 1, max: 168 }],
    toruRanking: [
        LIMIT_FIELD,
        { key: 'period', label: '対象期間', type: 'select', options: [
            { value: 'today', title: '今日' }, { value: 'tomorrow', title: '明日' },
            { value: 'threeDays', title: '3 日間' }, { value: 'week', title: '1 週間' },
        ] },
        { key: 'sort', label: '並び順', type: 'select', options: [
            { value: 'popularity', title: '人気度' }, { value: 'toru', title: 'トル数' }, { value: 'startAt', title: '放送開始' },
        ] },
        { key: 'aggregateBroadcasts', label: '同じ番組を放送局ごとに集約', type: 'boolean' },
    ],
    followedSeries: [LIMIT_FIELD],
    recording: [
        { ...LIMIT_FIELD, max: 20 },
        { key: 'showProgress', label: '進捗を表示', type: 'boolean' },
    ],
    recentRecordings: [
        LIMIT_FIELD,
        { key: 'genre', label: 'ジャンル', type: 'select', options: GENRE_OPTIONS },
        { key: 'channelId', label: '放送局 ID (0 = すべて)', type: 'number', min: 0, max: 2147483647 },
        { key: 'displayStyle', label: '表示形式', type: 'select', options: RECORDED_DISPLAY_OPTIONS },
    ],
    reserves: [
        LIMIT_FIELD,
        { key: 'rangeDays', label: '期間 (日)', type: 'number', min: 1, max: 30 },
        { key: 'status', label: '予約状態', type: 'select', options: RESERVE_STATUS_OPTIONS },
    ],
    reserveConflicts: [
        LIMIT_FIELD,
        { key: 'target', label: '対象番組', type: 'select', options: CONFLICT_TARGET_OPTIONS },
    ],
    storage: [
        { key: 'targetIndex', label: '対象 (0 = すべて、1 以上は一覧の番目)', type: 'number', min: 0, max: 20 },
        { key: 'displayStyle', label: '表示形式', type: 'select', options: STORAGE_DISPLAY_OPTIONS },
    ],
    missingEpisodes: [{ ...LIMIT_FIELD, max: 10 }],
    newPrograms: [{ ...LIMIT_FIELD, max: 10 }],
    section: [
        { key: 'title', label: '見出し (空なら区切り線のみ)', type: 'text', maxLength: 60 },
        { key: 'spacing', label: '余白', type: 'select', options: SPACING_OPTIONS },
    ],
    quickAccess: [{ key: 'items', label: '表示する機能', type: 'multiselect', options: QUICK_ACCESS_OPTIONS }],
    systemStatus: [{ key: 'items', label: '表示する項目', type: 'multiselect', options: SYSTEM_STATUS_OPTIONS }],
    edcbActivity: [{ ...LIMIT_FIELD, label: '通知の件数', max: 20 }],
    onAirPrograms: [
        { ...LIMIT_FIELD, max: 20 },
        { key: 'genre', label: 'ジャンル', type: 'select', options: GENRE_OPTIONS },
        { key: 'channelType', label: '放送波', type: 'select', options: CHANNEL_TYPE_OPTIONS },
    ],
    upcomingPrograms: [
        { key: 'sortBy', label: '並び順', type: 'select', options: UPCOMING_SORT_OPTIONS },
        LIMIT_FIELD,
        { key: 'hours', label: '期間 (時間)', type: 'number', min: 1, max: 168 },
        { key: 'genre', label: 'ジャンル', type: 'select', options: GENRE_OPTIONS },
        { key: 'channelType', label: '放送波', type: 'select', options: CHANNEL_TYPE_OPTIONS },
    ],
    savedSearches: [
        { ...LIMIT_FIELD, max: 20 },
        { key: 'pinnedOnly', label: 'ピン留めのみ', type: 'boolean' },
    ],
    viewRanking: [{ ...LIMIT_FIELD, max: 20 }],
};

/**
 * 種別ごとの既定設定を返す (呼び出しごとに新しいオブジェクトを返す)
 * @param kind: 種別
 * @return 種別に対応する設定 (kind は引数の値)
 */
export function defaultWidgetSettings<K extends DashboardWidgetKind>(kind: K): WidgetSettingsByKind[K];
export function defaultWidgetSettings(kind: DashboardWidgetKind): WidgetSettings {
    switch (kind) {
        case 'continueWatching':
            return { kind, customTitle: '', limit: 5, thumbnailSize: 'small' };
        case 'featuredPrograms':
            return { kind, customTitle: '', limit: 5, hours: 24 };
        case 'toruRanking':
            return { kind, customTitle: '', limit: 10, period: 'today', sort: 'toru', aggregateBroadcasts: true };
        case 'recording':
            return { kind, customTitle: '', limit: 5, showProgress: true };
        case 'recentRecordings':
            return { kind, customTitle: '', limit: 5, genre: -1, channelId: 0, displayStyle: 'card' };
        case 'reserves':
            return { kind, customTitle: '', limit: 5, rangeDays: 7, status: 'normal' };
        case 'reserveConflicts':
            return { kind, customTitle: '', limit: 5, target: 'all' };
        case 'storage':
            return { kind, customTitle: '', targetIndex: 0, displayStyle: 'bar' };
        case 'missingEpisodes':
            return { kind, customTitle: '', limit: 5 };
        case 'newPrograms':
            return { kind, customTitle: '', limit: 5 };
        case 'followedSeries':
            return { kind, customTitle: '', limit: 5, seriesIds: [] };
        case 'section':
            return { kind, customTitle: '', title: '', spacing: 'normal' };
        case 'quickAccess':
            return { kind, customTitle: '', items: ['onair', 'guide', 'recording', 'recorded', 'reserves', 'search'] };
        case 'systemStatus':
            return { kind, customTitle: '', items: ['backend', 'tuner', 'encode'] };
        case 'edcbActivity':
            return { kind, customTitle: '', limit: 5 };
        case 'onAirPrograms':
            return { kind, customTitle: '', limit: 8, genre: -1, channelType: 'all' };
        case 'upcomingPrograms':
            return { kind, customTitle: '', sortBy: 'toru', limit: 10, hours: 24, genre: -1, channelType: 'all' };
        case 'savedSearches':
            return { kind, customTitle: '', limit: 5, pinnedOnly: false };
        case 'viewRanking':
            return { kind, customTitle: '', limit: 10 };
    }
}

/** 整数として扱う値を範囲へ収める。数値でなければ fallback */
function clampInt(value: unknown, min: number, max: number, fallback: number): number {
    if (typeof value !== 'number' || Number.isFinite(value) === false) {
        return fallback;
    }
    const n = Math.trunc(value);
    return Math.min(max, Math.max(min, n));
}

function pickOption<T extends string | number>(value: unknown, options: readonly WidgetSettingOption[], fallback: T): T {
    const found = options.find(o => o.value === value);
    return found === undefined ? fallback : (found.value as T);
}

function pickBool(value: unknown, fallback: boolean): boolean {
    return typeof value === 'boolean' ? value : fallback;
}

function pickMulti<T extends string>(value: unknown, options: readonly WidgetSettingOption[], fallback: T[]): T[] {
    if (Array.isArray(value) === false) {
        return [...fallback];
    }
    const result: T[] = [];
    for (const item of value) {
        const found = options.find(o => o.value === item);
        if (found !== undefined && result.includes(found.value as T) === false) {
            result.push(found.value as T);
        }
    }
    return result;
}

/**
 * 保存値・取り込み値を検証して有効な設定へ正規化する。
 * 不正値は項目ごとに既定値へ戻し、未知キーは捨てる。例外は投げない。
 * @param kind: 種別
 * @param raw: 検証前の値 (任意の JSON 由来)
 * @return WidgetSettings (kind は引数の値に固定される)
 */
export function normalizeWidgetSettings(kind: DashboardWidgetKind, raw: unknown): WidgetSettings {
    const base = defaultWidgetSettings(kind);
    const src: Record<string, unknown> = typeof raw === 'object' && raw !== null && Array.isArray(raw) === false ? (raw as Record<string, unknown>) : {};
    const customTitle = typeof src.customTitle === 'string' ? src.customTitle.trim().slice(0, 40) : '';

    switch (base.kind) {
        case 'continueWatching':
            return {
                kind: base.kind,
                customTitle,
                limit: clampInt(src.limit, 1, 20, base.limit),
                thumbnailSize: src.thumbnailSize === 'large' ? 'large' : 'small',
            };
        case 'featuredPrograms':
            return { kind: base.kind, customTitle, limit: clampInt(src.limit, 1, 50, base.limit), hours: clampInt(src.hours, 1, 168, base.hours) };
        case 'toruRanking':
            return {
                kind: base.kind, customTitle, limit: clampInt(src.limit, 1, 50, base.limit),
                period: pickOption(src.period, [
                    { value: 'today', title: '今日' }, { value: 'tomorrow', title: '明日' },
                    { value: 'threeDays', title: '3 日間' }, { value: 'week', title: '1 週間' },
                ], base.period),
                sort: pickOption(src.sort, [
                    { value: 'popularity', title: '人気度' }, { value: 'toru', title: 'トル数' }, { value: 'startAt', title: '放送開始' },
                ], base.sort),
                aggregateBroadcasts: pickBool(src.aggregateBroadcasts, base.aggregateBroadcasts),
            };
        case 'recording':
            return { kind: base.kind, customTitle, limit: clampInt(src.limit, 1, 20, base.limit), showProgress: pickBool(src.showProgress, base.showProgress) };
        case 'recentRecordings':
            return {
                kind: base.kind,
                customTitle,
                limit: clampInt(src.limit, 1, 50, base.limit),
                genre: pickOption(src.genre, GENRE_OPTIONS, base.genre),
                channelId: clampInt(src.channelId, 0, 2147483647, base.channelId),
                displayStyle: src.displayStyle === 'compact' ? 'compact' : 'card',
            };
        case 'reserves':
            return {
                kind: base.kind,
                customTitle,
                limit: clampInt(src.limit, 1, 50, base.limit),
                rangeDays: clampInt(src.rangeDays, 1, 30, base.rangeDays),
                status: pickOption<ReserveFilterStatus>(src.status, RESERVE_STATUS_OPTIONS, base.status),
            };
        case 'reserveConflicts':
            return {
                kind: base.kind,
                customTitle,
                limit: clampInt(src.limit, 1, 50, base.limit),
                target: pickOption<'all' | 'rule' | 'manual'>(src.target, CONFLICT_TARGET_OPTIONS, base.target),
            };
        case 'storage':
            return {
                kind: base.kind,
                customTitle,
                targetIndex: clampInt(src.targetIndex, 0, 20, base.targetIndex),
                displayStyle: src.displayStyle === 'text' ? 'text' : 'bar',
            };
        case 'missingEpisodes':
            return { kind: base.kind, customTitle, limit: clampInt(src.limit, 1, 10, base.limit) };
        case 'newPrograms':
            return { kind: base.kind, customTitle, limit: clampInt(src.limit, 1, 10, base.limit) };
        case 'followedSeries':
            return {
                kind: base.kind, customTitle, limit: clampInt(src.limit, 1, 20, base.limit),
                seriesIds: Array.isArray(src.seriesIds)
                    ? [...new Set(src.seriesIds.filter((id): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0))].slice(0, 100)
                    : [],
            };
        case 'section':
            return {
                kind: base.kind,
                customTitle,
                title: typeof src.title === 'string' ? src.title.slice(0, 60) : base.title,
                spacing: pickOption<SpacingSize>(src.spacing, SPACING_OPTIONS, base.spacing),
            };
        case 'quickAccess':
            return { kind: base.kind, customTitle, items: pickMulti<QuickAccessTarget>(src.items, QUICK_ACCESS_OPTIONS, base.items) };
        case 'systemStatus':
            return { kind: base.kind, customTitle, items: pickMulti<SystemStatusItem>(src.items, SYSTEM_STATUS_OPTIONS, base.items) };
        case 'edcbActivity':
            return { kind: base.kind, customTitle, limit: clampInt(src.limit, 1, 20, base.limit) };
        case 'onAirPrograms':
            return {
                kind: base.kind,
                customTitle,
                limit: clampInt(src.limit, 1, 20, base.limit),
                genre: pickOption(src.genre, GENRE_OPTIONS, base.genre),
                channelType: pickOption<ChannelTypeFilter>(src.channelType, CHANNEL_TYPE_OPTIONS, base.channelType),
            };
        case 'upcomingPrograms':
            return {
                kind: base.kind,
                customTitle,
                sortBy: pickOption<UpcomingProgramsSettings['sortBy']>(src.sortBy, UPCOMING_SORT_OPTIONS, base.sortBy),
                limit: clampInt(src.limit, 1, 50, base.limit),
                hours: clampInt(src.hours, 1, 168, base.hours),
                genre: pickOption(src.genre, GENRE_OPTIONS, base.genre),
                channelType: pickOption<ChannelTypeFilter>(src.channelType, CHANNEL_TYPE_OPTIONS, base.channelType),
            };
        case 'savedSearches':
            return { kind: base.kind, customTitle, limit: clampInt(src.limit, 1, 20, base.limit), pinnedOnly: pickBool(src.pinnedOnly, base.pinnedOnly) };
        case 'viewRanking':
            return { kind: base.kind, customTitle, limit: clampInt(src.limit, 1, 20, base.limit) };
    }
}

/**
 * 種別が既知かを判定する (未知種別はレジストリ外のため描画対象にしない)
 * @param value: 任意の値
 */
export function isDashboardWidgetKind(value: unknown): value is DashboardWidgetKind {
    return typeof value === 'string' && (DASHBOARD_WIDGET_KINDS as readonly string[]).includes(value);
}
