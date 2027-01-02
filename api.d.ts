export type UnixtimeMS = number;

export type ChannelId = number;
export type ServiceId = number;
export type NetworkId = number;
export type ProgramId = number;
export type EventId = number;
export type RuleId = number;
export type ReserveId = number;

export interface PowerCancelResponse { canceled: boolean; }
export type RecordedId = number;
export type RecordedHistoryId = number;
export type VideoFileId = number;
export type VideoFileType = 'ts' | 'encoded';
export type WatchStatus = 'unwatched' | 'watching' | 'watched';
export type ThumbnailId = number;
export type DropLogFileId = number;
export type RecordedTagId = number;
export type SavedSearchId = number;
export interface ClientSettingsResponse {
    settings: Record<string, unknown>;
    updatedAt: UnixtimeMS;
}
export interface PutClientSettingsOption {
    settings: Record<string, unknown>;
    baseUpdatedAt: UnixtimeMS;
}

export type DashboardDevice = 'desktop' | 'tablet' | 'mobile';
export interface DashboardLayoutWidget {
    id: string;
    type: string;
    x: number;
    y: number;
    w: number;
    h: number;
    settings: Record<string, unknown>;
    settingsSchemaVersion: number;
}
export interface DashboardLayout {
    schemaVersion: number;
    revision: number;
    widgets: DashboardLayoutWidget[];
}
export interface DashboardPersonalLayout {
    mode: 'inherit' | 'custom';
    layout: DashboardLayout | null;
    baseDefaultRevision: number | null;
    updatedAt: UnixtimeMS;
    revision: number;
}
export interface DashboardLayoutDefaults {
    schemaVersion: number;
    revision: number;
    layouts: Record<DashboardDevice, DashboardLayout>;
    updatedAt: UnixtimeMS;
    updatedBy: number | null;
}
export interface DashboardLayoutSettingsResponse {
    authMode: 'authenticated' | 'anonymous';
    defaults: DashboardLayoutDefaults;
    personal: Record<DashboardDevice, DashboardPersonalLayout>;
    effective: Record<DashboardDevice, { source: 'personal' | 'system' | 'builtin'; revision: number; layout: DashboardLayout }>;
}
export interface PutDashboardLayoutOption {
    changes: Partial<Record<DashboardDevice,
        { mode: 'inherit'; baseRevision: number } |
        { mode: 'custom'; layout: DashboardLayout; baseRevision: number }
    >>;
}
export interface DashboardSystemLayoutSettingsResponse {
    published: DashboardLayoutDefaults;
    draft: DashboardLayoutDefaults;
    history: Array<DashboardLayoutDefaults & { id: number }>;
}
export interface PutDashboardSystemLayoutDraftOption {
    layouts: Record<DashboardDevice, DashboardLayout>;
    baseRevision: number;
}
export interface DashboardSystemLayoutRevisionOption { baseRevision: number; }
export interface RollbackDashboardSystemLayoutOption extends DashboardSystemLayoutRevisionOption { historyId: number; }
export type RecordingPresetId = number;
export type EncodeId = number;
export type ChannelType =
    | 'GR'
    | 'BS'
    | 'CS'
    | 'SKY'
    | 'NW1'
    | 'NW2'
    | 'NW3'
    | 'NW4'
    | 'NW5'
    | 'NW6'
    | 'NW7'
    | 'NW8'
    | 'NW9'
    | 'NW10'
    | 'NW11'
    | 'NW12'
    | 'NW13'
    | 'NW14'
    | 'NW15'
    | 'NW16'
    | 'NW17'
    | 'NW18'
    | 'NW19'
    | 'NW20'
    | 'NW21'
    | 'NW22'
    | 'NW23'
    | 'NW24'
    | 'NW25'
    | 'NW26'
    | 'NW27'
    | 'NW28'
    | 'NW29'
    | 'NW30'
    | 'NW31'
    | 'NW32'
    | 'NW33'
    | 'NW34'
    | 'NW35'
    | 'NW36'
    | 'NW37'
    | 'NW38'
    | 'NW39'
    | 'NW40' // NWを追加
    | 'BS4K' // 新4K8K衛星放送 (BS)
    | 'CS4K'; // 新4K8K衛星放送 (CS)
export type BroadcastRegionId = string;

/**
 * 地上デジタル放送の地域 (地域符号ベース)
 */
export interface BroadcastRegionItem {
    id: BroadcastRegionId; // 地域 id (例: kanto)
    name: string; // 表示名 (例: 関東)
    order: number; // 表示順 (都道府県コード。判定不能な「その他」は 99)
}

export type BroadcastAffiliationId = string;

/**
 * 地上デジタル放送の系列 (BIT の系列識別ベース)
 */
export interface BroadcastAffiliationItem {
    id: BroadcastAffiliationId; // 系列 id (例: ntv)
    name: string; // 表示名 (例: 日テレ系 (NNN))
    order: number; // 表示順 (独立系は 90、未分類は 99)
}

export type ProgramGenreLv1 = number;
export type ProgramGenreLv2 = number;
export type ProgramVideoType = 'mpeg2' | 'h.264' | 'h.265';
export type ProgramVideoResolution = '240p' | '480i' | '480p' | '720p' | '1080i' | '2160p' | '4320p';
export type ProgramAudioSamplingRate = 16000 | 22050 | 24000 | 32000 | 44100 | 48000;

/**
 * 音声 ES の情報 (Mirakurun の Program.audios[] 相当)
 */
export interface ProgramAudioInfo {
    // 0x02 = デュアルモノラル (二か国語)、0x03 = ステレオ
    componentType: number;
    componentTag?: number;
    isMain: boolean;
    samplingRate?: ProgramAudioSamplingRate;
    langs?: string[];
}
export type RawExtended = { [description: string]: string };
export type StreamId = number;
export type StreamType = 'LiveStream' | 'LiveHLS' | 'RecordedStream' | 'RecordedHLS';

/**
 * チャンネル情報
 */
export interface ChannelItem {
    id: ChannelId;
    serviceId: ServiceId;
    networkId: NetworkId;
    name: string;
    halfWidthName: string;
    remoteControlKeyId?: number;
    hasLogoData: boolean;
    channelType: ChannelType;
    channel: string;
    type?: number;
    region?: BroadcastRegionItem; // 地上波系のみ。BS / CS / SKY は undefined
    affiliation?: BroadcastAffiliationItem; // 地上波系のみ。BIT 未受信の局は「未分類」になる
}

/**
 * 手動予約編集オプション
 */
export interface EditManualReserveOption {
    allowEndLack: boolean; // 末尾切れを許すか
    recordAllServices?: boolean;
    startMarginSec?: number | null;
    endMarginSec?: number | null;
    priority?: number;
    conflictPolicy?: ConflictPolicy;
    tags?: RecordedTagId[];
    finishCommandName?: string | null;
    saveOption?: ReserveSaveOption;
    encodeOption?: ReserveEncodedOption;
}

/**
 * 手動予約オプション
 */
export interface ManualReserveOption extends EditManualReserveOption {
    programId?: ProgramId; // program ID undefined の場合は時刻指定予約
    timeSpecifiedOption?: {
        name: string;
        channelId: ChannelId;
        startAt: UnixtimeMS;
        endAt: UnixtimeMS;
    };
}

/**
 * 予約情報取得タイプ
 */
export type GetReserveType = 'all' | 'normal' | 'conflict' | 'skip' | 'overlap';

/**
 * 予約情報取得オプション
 */
export interface GetReserveOption {
    type?: GetReserveType;
    isHalfWidth: boolean;
    ruleId?: RuleId;
    offset?: number;
    limit?: number;
}

/**
 * 予約情報
 */
export interface Reserves {
    reserves: ReserveItem[];
    total: number;
}

/**
 * 予約番組情報
 */
export interface ReserveItem {
    /**
     * 予約情報
     */
    id: ReserveId;
    /** 推定録画サイズ (byte、録画設定の想定ビットレートと余裕を含む) */
    estimatedSize?: number;
    ruleId?: RuleId;
    isSkip: boolean;
    isConflict: boolean;
    conflictInfo?: ReservationConflict;
    isOverlap: boolean;
    allowEndLack: boolean;
    recordAllServices?: boolean;
    startMarginSec?: number | null;
    endMarginSec?: number | null;
    priority: number;
    conflictPolicy: ConflictPolicy;
    isTimeSpecified: boolean;
    /**
     * 放送終了時刻が未定か (ARIB の duration = 0xFFFFFF)。true なら endAt は暫定値
     */
    isTimeUndefined?: boolean;
    /**
     * 前番組の延長などで番組開始を待っている (EIT[p/f] 追従中) か
     */
    isFollowingSchedule?: boolean;
    tags?: RecordedTagId[];
    finishCommandName?: string | null;
    /**
     * 保存オプション
     */
    parentDirectoryName?: string;
    directory?: string;
    recordedFormat?: string;
    /**
     * エンコード情報
     */
    encodeMode1?: string;
    encodeParentDirectoryName1?: string;
    encodeDirectory1?: string;
    encodeMode2?: string;
    encodeParentDirectoryName2?: string;
    encodeDirectory2?: string;
    encodeMode3?: string;
    encodeParentDirectoryName3?: string;
    encodeDirectory3?: string;
    isDeleteOriginalAfterEncode: boolean;
    /** planner の計画上の割当。実際のチューナーは Mirakurun が選択 */
    plannedTunerIndex?: number | null;
    /**
     * 番組情報
     */
    programId?: ProgramId;
    channelId: ChannelId;
    startAt: UnixtimeMS;
    endAt: UnixtimeMS;
    name: string;
    description?: string;
    extended?: string;
    rawExtended?: RawExtended;
    genre1?: ProgramGenreLv1;
    subGenre1?: ProgramGenreLv2;
    genre2?: ProgramGenreLv1;
    subGenre2?: ProgramGenreLv2;
    genre3?: ProgramGenreLv1;
    subGenre3?: ProgramGenreLv2;
    videoType?: ProgramVideoType;
    videoResolution?: ProgramVideoResolution;
    videoStreamContent?: number;
    videoComponentType?: number;
    audioSamplingRate?: ProgramAudioSamplingRate;
    audioComponentType?: number;
}

/**
 * 予約の競合内容
 */
export interface ReservationConflict {
    type:
        | 'NO_TUNER'
        | 'PRIORITY_PREEMPTED'
        | 'PARTIAL_HEAD'
        | 'PARTIAL_TAIL'
        | 'PARTIAL'
        | 'MARGIN_OVERLAP'
        | 'BACKEND_UNAVAILABLE';
    affectedMs: number;
    conflictingReserveIds: ReserveId[];
}

/**
 * 予約情報のリスト取得オプション
 */
export interface GetReserveListsOption {
    startAt: UnixtimeMS;
    endAt: UnixtimeMS;
}

/**
 * 予約情報のリスト
 * 予約, 除外, 重複, 競合の reserveId リスト
 */
export interface ReserveLists {
    normal: ReserveListItem[];
    conflicts: ReserveListItem[];
    skips: ReserveListItem[];
    overlaps: ReserveListItem[];
}

/**
 * 予約リストitem
 */
export interface ReserveListItem {
    reserveId: ReserveId;
    programId?: ProgramId;
    ruleId?: RuleId;
}

export interface ReserveCnts {
    normal: number;
    conflicts: number;
    skips: number;
    overlaps: number;
}

/**
 * 放送波の状態
 * true のもが有効
 */
export interface BroadcastStatus {
    GR: boolean;
    BS: boolean;
    CS: boolean;
    SKY: boolean;
    NW1: boolean;
    NW2: boolean;
    NW3: boolean;
    NW4: boolean;
    NW5: boolean;
    NW6: boolean;
    NW7: boolean;
    NW8: boolean;
    NW9: boolean;
    NW10: boolean;
    NW11: boolean;
    NW12: boolean;
    NW13: boolean;
    NW14: boolean;
    NW15: boolean;
    NW16: boolean;
    NW17: boolean;
    NW18: boolean;
    NW19: boolean;
    NW20: boolean;
    NW21: boolean;
    NW22: boolean;
    NW23: boolean;
    NW24: boolean;
    NW25: boolean;
    NW26: boolean;
    NW27: boolean;
    NW28: boolean;
    NW29: boolean;
    NW30: boolean;
    NW31: boolean;
    NW32: boolean;
    NW33: boolean;
    NW34: boolean;
    NW35: boolean;
    NW36: boolean;
    NW37: boolean;
    NW38: boolean;
    NW39: boolean;
    NW40: boolean;
    BS4K: boolean;
    CS4K: boolean;
}

/**
 * Rule
 */
export interface Rule extends AddRuleOption {
    id: RuleId;
    reservesCnt?: number;
}

export interface RuleKeywordItem {
    id: RuleId;
    keyword: string;
}

/**
 * ルールのキーワード検索結果
 */
export interface RuleKeywordInfo {
    items: RuleKeywordItem[];
}

/**
 * Rule 追加オプション
 */
export interface AddRuleOption {
    isTimeSpecification: boolean;
    searchOption: RuleSearchOption;
    reserveOption: RuleReserveOption;
    saveOption?: ReserveSaveOption;
    encodeOption?: ReserveEncodedOption;
}

export interface PreemptedReserve {
    reserveId: ReserveId;
    reason: 'PRIORITY_PREEMPTED';
}

export interface AddedReserve {
    reserveId: ReserveId;
    preemptedReserves: PreemptedReserve[];
}

/**
 * ジャンル
 */
export interface Genre {
    genre: ProgramGenreLv1;
    subGenre?: ProgramGenreLv2;
}

/**
 * 時刻指定
 * program id 予約の場合は動画の長さ
 * 時刻指定予約の場合は時刻範囲 (0 ~  60 * 24)
 */
export interface SearchTime {
    // program id 予約の場合は 0 ~ 23 時の開始時刻を指定する
    // 時刻予約の場合は 0 時を 0 とした 0 ~ (60 * 50 * 24) - 1 秒までの開始時刻を指定する
    start?: number;
    // program id 予約の場合は 1 ~ 23 時間の長さを指定する
    // 時刻予約の場合は秒で時間の長さを指定する 1 ~ 60 * 50 * 24 秒
    range?: number;
    /** 時単位指定を分単位へ拡張する開始分 (0-59) */
    startMinute?: number;
    /** 時単位指定を分単位へ拡張する範囲 (分) */
    rangeMinute?: number;
    // 曜日指定 0x01, 0x02, 0x04, 0x08, 0x10, 0x20 ,0x40 が日〜土に対応するので and 演算で曜日を指定する
    week: number;
}

/**
 * 検索期間指定
 */
export interface SearchPeriod {
    startAt: UnixtimeMS;
    endAt: UnixtimeMS;
}

/**
 * Rule 検索オプション
 */
export interface RuleSearchOption {
    keyword?: string; // 検索キーワード
    ignoreKeyword?: string; // 除外検索キーワード
    ignoreKeywordMatch?: 'all' | 'any'; // 除外語の一致条件
    isFuzzy?: boolean; // あいまい検索
    isGenreExclusion?: boolean; // ジャンルを除外
    isChannelExclusion?: boolean; // 放送局を除外
    isTimeExclusion?: boolean; // 時刻範囲を除外
    keyCS?: boolean; // 大文字小文字区別有効化 (検索キーワード)
    keyRegExp?: boolean; // 正規表現 (検索キーワード)
    name?: boolean; // 番組名 (検索キーワード)
    description?: boolean; // 概要 (検索キーワード)
    extended?: boolean; // 詳細 (検索キーワード)
    ignoreKeyCS?: boolean; // 大文字小文字区別有効化 (除外検索キーワード)
    ignoreKeyRegExp?: boolean; // 正規表現 (除外検索キーワード)
    ignoreName?: boolean; // 番組名 (除外検索キーワード)
    ignoreDescription?: boolean; // 概要 (除外検索キーワード)
    ignoreExtended?: boolean; // 詳細 (除外検索キーワード)
    GR?: boolean; // GR
    BS?: boolean; // BS
    CS?: boolean; // CS
    SKY?: boolean; // SKY
    NW1?: boolean; // NW
    NW2?: boolean; // NW
    NW3?: boolean; // NW
    NW4?: boolean; // NW
    NW5?: boolean; // NW
    NW6?: boolean; // NW
    NW7?: boolean; // NW
    NW8?: boolean; // NW
    NW9?: boolean; // NW
    NW10?: boolean; // NW
    NW11?: boolean; // NW
    NW12?: boolean; // NW
    NW13?: boolean; // NW
    NW14?: boolean; // NW
    NW15?: boolean; // NW
    NW16?: boolean; // NW
    NW17?: boolean; // NW
    NW18?: boolean; // NW
    NW19?: boolean; // NW
    NW20?: boolean; // NW
    NW21?: boolean; // NW
    NW22?: boolean; // NW
    NW23?: boolean; // NW
    NW24?: boolean; // NW
    NW25?: boolean; // NW
    NW26?: boolean; // NW
    NW27?: boolean; // NW
    NW28?: boolean; // NW
    NW29?: boolean; // NW
    NW30?: boolean; // NW
    NW31?: boolean; // NW
    NW32?: boolean; // NW
    NW33?: boolean; // NW
    NW34?: boolean; // NW
    NW35?: boolean; // NW
    NW36?: boolean; // NW
    NW37?: boolean; // NW
    NW38?: boolean; // NW
    NW39?: boolean; // NW
    NW40?: boolean; // NW
    BS4K?: boolean; // 新4K8K衛星放送
    CS4K?: boolean; // 新4K8K衛星放送
    channelIds?: ChannelId[]; // channels ids
    genres?: Genre[];
    times?: SearchTime[]; // 開始時間からの有効時間
    isFree?: boolean; // 無料放送か
    durationMin?: number; // 番組最小時間
    durationMax?: number; // 番組最大時間
    searchPeriods?: SearchPeriod[]; // 検索対象期間
}

/**
 * ルール予約オプション
 */
export interface RuleReserveOption {
    enable: boolean; // ルールが有効か
    recordAllServices?: boolean;
    allowEndLack: boolean; // 末尾切れを許可するか
    startMarginSec?: number | null;
    endMarginSec?: number | null;
    priority?: number;
    conflictPolicy?: ConflictPolicy;
    avoidDuplicate: boolean; // 録画済みの重複番組を排除するか
    periodToAvoidDuplicate?: number; // 重複を避ける期間
    tags?: RecordedTagId[]; // 録画完了後に付与する tag 設定
    finishCommandName?: string | null;
}

export type ConflictPolicy =
    'STRICT' | 'ALLOW_END_LACK' | 'ALLOW_HEAD_LACK' | 'ALLOW_PARTIAL' | 'PREEMPT_LOWER_PRIORITY';

/**
 * 保存オプション
 */
export interface ReserveSaveOption {
    parentDirectoryName?: string; // 親保存ディレクトリ
    directory?: string; // 保存ディレクトリ
    recordedFormat?: string; // ファイル名フォーマット
}

/**
 * エンコードオプション
 */
export interface ReserveEncodedOption {
    mode1?: string; // エンコードモード
    encodeParentDirectoryName1?: string; // 親保存ディレクトリ
    directory1?: string; // 保存先ディレクトリ
    mode2?: string;
    encodeParentDirectoryName2?: string;
    directory2?: string;
    mode3?: string;
    encodeParentDirectoryName3?: string;
    directory3?: string;
    isDeleteOriginalAfterEncode: boolean;
}

/**
 * ルール情報
 */
export interface Rules {
    rules: Rule[];
    total: number;
}

/**
 * ルール情報取得オプション
 */
export interface GetRuleOption {
    offset?: number;
    limit?: number;
    type?: GetReserveType;
    keyword?: string;
}

/**
 * 録画一覧情報
 */
export interface Records {
    records: RecordedItem[];
    total: number;
}

/** 録画字幕の全文検索結果 */
export interface CaptionSearchResult {
    recordedId: RecordedId;
    positionMs: number;
    text: string;
    source: 'subtitle' | 'transcription' | 'ocr';
}

export interface HeavyAnalysisBenchmarkRequest {
    kind: 'd1' | 'd2';
}

export interface HeavyAnalysisBenchmarkStatus {
    jobId: string;
    kind: 'd1' | 'd2';
    recordedId: RecordedId;
    status: 'queued' | 'running' | 'completed' | 'failed';
    programDurationMs: number;
    queuedAt: number;
    startedAt?: number;
    finishedAt?: number;
    elapsedMs?: number;
    passed?: boolean;
    /** Host-wide CPU utilization sampled during the benchmark. */
    cpuUtilizationAveragePercent?: number;
    cpuUtilizationMaxPercent?: number;
    /** False means NVIDIA GPU utilization could not be sampled. */
    gpuUtilizationAvailable?: boolean;
    gpuUtilizationAveragePercent?: number;
    gpuUtilizationMaxPercent?: number;
}

/**
 * Recorded
 */
export interface RecordedItem {
    id: RecordedId;
    ruleId?: RuleId;
    programId?: ProgramId;
    channelId: ChannelId;
    /** 全サービス TS を含む録画か */
    recordAllServices?: boolean;
    /** 既定再生サービス ID */
    recordedServiceId?: number;
    channelName?: string; // 録画時点の放送局名 (channel テーブルから放送局情報が失われた場合の表示用)
    // TS 解析 (SDT) で読み取った放送局名。実際に録画されたストリームに入っていた名前なので
    // 表示ではこれを最優先で使う (解析していない録画・局名を取れなかった録画では入らない)
    tsChannelName?: string;
    startAt: UnixtimeMS;
    endAt: UnixtimeMS;
    name: string;
    description?: string;
    extended?: string;
    rawExtended?: RawExtended;
    genre1?: ProgramGenreLv1;
    subGenre1?: ProgramGenreLv2;
    genre2?: ProgramGenreLv1;
    subGenre2?: ProgramGenreLv2;
    genre3?: ProgramGenreLv1;
    subGenre3?: ProgramGenreLv2;
    videoType?: ProgramVideoType;
    videoResolution?: ProgramVideoResolution;
    videoStreamContent?: number;
    videoComponentType?: number;
    audioSamplingRate?: ProgramAudioSamplingRate;
    audioComponentType?: number;
    isRecording: boolean;
    thumbnails?: ThumbnailId[];
    videoFiles?: VideoFile[];
    dropLogFile?: DropLogFile;
    tags?: RecordedTag[];
    isEncoding: boolean;
    isProtected: boolean;
    recordingStatus?: 'completed' | 'partial' | 'failed' | 'canceled';
    /** 録画開始時にキャッシュから取得した全国トル数。変更前に保存した録画は当該局の値。0 は取得済み、未取得は未設定 */
    toruCount?: number;
    /** toruCount の人気度計算に使われた基準値 */
    toruHighlightBase?: number;
    /** トル数データの取得時刻 (録画時刻とは別) */
    toruCapturedAt?: UnixtimeMS;
    endReason?: string;
    transportGaps?: RecordingTransportGap[];
    // 録画セッションの結果 (status と欠落秒数)。セッションが無い録画・結果が確定していない録画では入らない
    recordingResult?: RecordedRecordingResult;
    // シリーズに紐づいている場合の作品・話数情報 (一覧のタイトル表示に使う)。
    // featureFlags.seriesLibrary が無効な場合と、シリーズ未確定の録画では入らない
    series?: RecordedSeriesInfo;
}

export interface RecordedService {
    serviceId: number;
    name: string;
    kind: 'video' | 'oneseg' | 'audio';
    video: { codec: string; width: number; height: number } | null;
    audioCount: number;
    programName?: string | null;
    programStartAt?: UnixtimeMS | null;
}

export interface RecordedServiceList {
    services: RecordedService[];
    defaultServiceId: number | null;
}

/** 一覧・詳細で返す録画結果。gapSec は受信断の合計秒数 (区間の終わりが不明なら null) */
export interface RecordedRecordingResult {
    status: 'completed' | 'partial' | 'failed' | 'canceled';
    gapSec: number | null;
}

export interface RecordingTransportGap {
    startAt: UnixtimeMS;
    endAt?: UnixtimeMS;
    reason: string;
}

export interface RecordingAttemptItem {
    id: number;
    sessionId: number;
    attemptNo: number;
    requestedAt: UnixtimeMS;
    firstDataAt?: UnixtimeMS;
    endedAt?: UnixtimeMS;
    closeReason: string;
    errorCode: string;
    priority: number;
    bytesReceived: number;
    fileOffsetStart?: number;
    fileOffsetEnd?: number;
    /** 録画 stream を出した放送受信バックエンドの id (追加バックエンド導入前の記録は無い) */
    backendId?: string;
    /** 直前の候補・上流から切り替えた理由。切替が無ければ無い */
    failoverReason?: string;
}

export interface RecordingSessionItem {
    id: number;
    reserveId: number;
    recordedId?: RecordedId;
    programId?: ProgramId;
    channelId: ChannelId;
    state: string;
    scheduledStartAt: UnixtimeMS;
    scheduledEndAt: UnixtimeMS;
    actualStartAt?: UnixtimeMS;
    actualEndAt?: UnixtimeMS;
    startReason?: string;
    endReason?: string;
    resultStatus?: 'completed' | 'partial' | 'failed' | 'canceled';
    retryCount: number;
    createdAt?: UnixtimeMS;
    updatedAt?: UnixtimeMS;
    attempts: RecordingAttemptItem[];
}

export interface RecordingResultSession {
    id: number;
    reserveId: number;
    recordedId?: RecordedId;
    programId?: ProgramId;
    channelId: ChannelId;
    state: string;
    scheduledStartAt: UnixtimeMS;
    scheduledEndAt: UnixtimeMS;
    actualStartAt?: UnixtimeMS;
    actualEndAt?: UnixtimeMS;
    startReason?: string;
    endReason?: string;
    resultStatus?: 'completed' | 'partial' | 'failed' | 'canceled';
    retryCount: number;
    createdAt: UnixtimeMS;
    updatedAt: UnixtimeMS;
    name?: string;
    channelName?: string;
    ruleId?: RuleId;
    isTimeSpecified: boolean;
}

export interface RecordingResultList {
    items: RecordingResultSession[];
    total: number;
    offset: number;
    limit: number;
}

export interface RecordingResultQuery {
    result?: 'completed' | 'partial' | 'failed' | 'canceled';
    from?: UnixtimeMS;
    to?: UnixtimeMS;
    ruleId?: RuleId;
    keyword?: string;
    isHalfWidth?: boolean; // 番組名と放送局名を半角で取得するか
    offset: number;
    limit: number;
}

export interface RecordingResultDetail {
    session: RecordingResultSession;
    attempts: RecordingAttemptItem[];
    continuation?: RecordingContinuationItem;
    continuations?: RecordingContinuationItem[];
    continuationReadEnabled?: boolean;
    continuationPreviewEnabled?: boolean;
    continuationPrimaryCandidate?: boolean;
    continuationMergeEnabled?: boolean;
}

export interface ContinuationMergeStatus {
    recordedId: number;
    sessionId: number;
    state: 'running' | 'completed' | 'failed';
    startedAt: number;
    endedAt?: number;
    videoFileId?: number;
    error?: string;
}

export interface RecordingContinuationItem {
    segmentNo?: number;
    state: 'planned' | 'opened' | 'closed';
    destinationName: string;
    folder: string;
    createdAt: number;
    observedSize?: number;
    inspection?: 'present' | 'missing' | 'changed' | 'unconfirmed' | 'unavailable';
}

export interface RecordingSessions {
    sessions: RecordingSessionItem[];
}

/**
 * 録画に紐づくシリーズ・エピソード情報
 */
export interface RecordedSeriesInfo {
    seriesId: SeriesId;
    seriesTitle: string;
    seasonNumber: number | null;
    episodeNumber: number | null;
    episodeLabel: string | null;
    // 作品辞書から引けたサブタイトル
    episodeTitle: string | null;
    // 放送回コメント (しょぼいカレンダーの ProgComment 由来、または画面から編集したもの)
    episodeComment: string | null;
    episodeCommentSource: 'dictionary' | 'manual' | null;
    airType: string;
}

/**
 * VideoFile
 */
export interface VideoFile {
    id: VideoFileId;
    name: string;
    filename: string;
    type: VideoFileType;
    size: number;
    watchHistory?: WatchHistory;
    // ffprobe で実測したメタデータ (未解析の場合は undefined)
    duration?: number; // 実測の動画長 (秒)
    startTime?: number; // コンテナの開始オフセット (秒)
    startAt?: UnixtimeMS; // 録画ファイル先頭に対応する実時刻
    videoCodec?: string;
    audioCodec?: string;
    width?: number;
    height?: number;
    bitRate?: number;
}

/** オフライン保存 API の追加保存形式 */
export type OfflineVideoFormat = 'fmp4';

/** オフライン保存ストリームの先頭メタデータ */
export interface OfflineVideoStreamMetadata {
    videoFileId: VideoFileId;
    fileSize: number;
    duration: number;
    profile: string;
    formatVersion: 2;
    format?: OfflineVideoFormat;
}

/**
 * 録画ファイルの実測メタデータ
 */
export interface VideoFileMetadataResult {
    videoFileId: VideoFileId;
    duration: number | null;
    startTime: number | null;
    startAt: UnixtimeMS | null;
    videoCodec: string | null;
    audioCodec: string | null;
    width: number | null;
    height: number | null;
    bitRate: number | null;
    size: number;
}

/**
 * 録画ファイルのメタデータ解析状況
 */
export interface VideoFileMetadataStatus {
    total: number;
    analyzed: number;
    unanalyzed: number;
}

export interface AnalyzeVideoFilesOption {
    // 一度に解析する上限件数。省略時は 100 件
    limit?: number;
}

export interface AnalyzeVideoFilesResult {
    analyzed: number;
    failed: number;
    remaining: number;
}

export interface ReanalyzeTsInfoOption {
    // 開始位置 (id 昇順、省略時 0)。前回の結果の nextOffset をそのまま渡す
    offset?: number;
    // 一度に解析する上限件数。省略時は 100 件
    limit?: number;
}

export interface ReanalyzeTsInfoResult {
    analyzed: number;
    failed: number;
    // 次回に渡す offset。すべて処理し終えた場合は null
    nextOffset: number | null;
    total: number;
}

/**
 * 一括解析ジョブの種別。
 * 'metadata': ffprobe / 'tsInfo': TS (PSI/SI) /
 * 'channel': 保存済みの TS 解析結果から放送局を録画情報へ反映する (ファイルは読み直さない)
 */
export type VideoAnalyzeJobType = 'metadata' | 'tsInfo' | 'channel';

/**
 * 一括解析ジョブの対象。'unanalyzed': 未解析のみ / 'all': 解析済みも含めて全件を再解析
 */
export type VideoAnalyzeJobMode = 'unanalyzed' | 'all';

export type VideoAnalyzeJobStatus = 'idle' | 'running' | 'succeeded' | 'failed' | 'canceled';

export interface StartVideoAnalyzeJobOption {
    type: VideoAnalyzeJobType;
    // 省略時は 'unanalyzed'
    mode?: VideoAnalyzeJobMode;
    // 指定するとその録画のファイルだけを対象にする (省略時は全件)。
    // 解析済みかどうかに関わらず必ず解析し直す
    recordedId?: RecordedId;
}

/**
 * 一括解析ジョブの状況。
 * サーバ側で進行するため、画面を閉じても件数を取得し続けられる
 */
export interface VideoAnalyzeJob {
    status: VideoAnalyzeJobStatus;
    // 対象を 1 録画に絞っている場合の録画 id
    recordedId?: RecordedId | null;
    // 実行中・直近のジョブの種別 (一度も実行していなければ null)
    type: VideoAnalyzeJobType | null;
    mode: VideoAnalyzeJobMode | null;
    // 開始時点の対象件数
    total: number;
    // 処理済み件数 (成功 + 失敗)
    processed: number;
    analyzed: number;
    failed: number;
    startedAt: UnixtimeMS | null;
    finishedAt: UnixtimeMS | null;
    // ジョブ自体が中断した場合の理由
    error: string | null;
}

export interface DashboardData {
    recording: Records;
    recentlyRecorded: Records;
    upcomingReserves: Reserves;
    reserveCounts: ReserveCnts;
}

export interface WatchHistory {
    videoFileId: VideoFileId;
    recordedId: RecordedId;
    position: number;
    duration: number;
    status: WatchStatus;
    updatedAt: UnixtimeMS;
}
/**
 * 視聴履歴一覧の 1 件 (履歴 + 対象の録画情報)
 */
export interface WatchHistoryRecord extends WatchHistory {
    // 録画情報 (録画が削除済みの場合は null)
    recorded: RecordedItem | null;
}

export interface WatchHistoryRecords {
    records: WatchHistoryRecord[];
    total: number;
}

export interface GetWatchHistoryOption {
    offset?: number;
    limit?: number;
    status?: WatchStatus;
    isHalfWidth: boolean;
}

/**
 * 視聴完了回数のランキング 1 件 (録画単位。誰が見たかは含めない)
 */
export interface WatchViewRankingItem {
    // 順位 (1 始まり)。同じ回数は同順位
    rank: number;
    recordedId: RecordedId;
    // 視聴完了回数の合計
    viewCount: number;
    // 録画情報 (録画が削除済みの場合は null)
    recorded: RecordedItem | null;
}

export interface WatchViewRanking {
    records: WatchViewRankingItem[];
    total: number;
}

export interface GetWatchViewRankingOption {
    offset?: number;
    limit?: number;
    isHalfWidth: boolean;
}

/**
 * 話数の視聴状態 (話数に紐付く全録画のファイル単位履歴と手動設定から求める)
 */
export interface SeriesEpisodeWatch {
    episodeId: number;
    seriesId: number;
    // 話数番号 (不明なら null)
    number: number | null;
    title: string | null;
    // 表示用の視聴状態。手動設定とファイル履歴のうち新しい方で決まる
    status: WatchStatus;
    // ファイル単位の履歴だけから決めた状態 (手動設定を含まない)
    autoStatus: WatchStatus;
    // status が手動設定で決まっているか
    manual: boolean;
    // 最大進捗 (0〜1)。録画の履歴が無ければ null
    progress: number | null;
    // 最大進捗のファイルの再生位置・長さ (秒)
    position: number;
    duration: number;
    bestRecordedId: RecordedId | null;
    bestVideoFileId: VideoFileId | null;
    // 話数に関わる最新の更新時刻 (無ければ null)
    updatedAt: UnixtimeMS | null;
}
export interface SeriesEpisodeWatchResult {
    seriesId: number;
    episodes: SeriesEpisodeWatch[];
}
/**
 * 話数の視聴状態 1 件 (シリーズ名と対象の録画情報付き)
 */
export interface EpisodeWatchRecord extends SeriesEpisodeWatch {
    seriesTitle: string | null;
    // 最大進捗の録画情報 (録画が削除済みなら null)
    recorded: RecordedItem | null;
}
export interface EpisodeWatchRecords {
    records: EpisodeWatchRecord[];
    total: number;
}
export interface GetEpisodeWatchOption {
    offset?: number;
    limit?: number;
    status?: WatchStatus;
    isHalfWidth: boolean;
}
export interface PutEpisodeWatchOption {
    status: 'watched' | 'unwatched';
}

export interface UpdatePlaybackPositionOption {
    position: number;
    duration: number;
}

export interface DropLogFile {
    id: DropLogFileId;
    errorCnt: number;
    dropCnt: number;
    scramblingCnt: number;
}

/**
 * Recorded tag
 */
export interface RecordedTag {
    id: RecordedTagId;
    name: string;
    color: string;
    parentId?: number | null;
}

export interface RecordedTags {
    tags: RecordedTag[];
    total: number;
}

/**
 * recorded 取得オプション
 */
export interface GetRecordedOption {
    isHalfWidth: boolean;
    offset?: number;
    limit?: number;
    isReverse?: boolean;
    /** Sort by the recording-time Toru snapshot before applying offset/limit. */
    sortBy?: 'toruCount';
    ruleId?: RuleId;
    channelId?: ChannelId;
    genre?: ProgramGenreLv1;
    keyword?: string;
    hasOriginalFile?: boolean;
    tagId?: RecordedTagId;
    /** 視聴履歴に完了 (watched) がない録画だけに絞る (録画単位) */
    unwatched?: boolean;
    /** 曜日のビット (日=1, 月=2, 火=4, 水=8, 木=16, 金=32, 土=64)。開始時刻の日本時間で判定する */
    weekdays?: number;
}

/**
 * recorded が持つ channelId のリスト
 */
export interface RecordedChannelListItem {
    cnt: number; // 個数
    channelId: ChannelId; // 放送局 id
}

/**
 * recorded が持つ genre のリスト
 */
export interface RecordedGenreListItem {
    cnt: number; // 個数
    genre: ProgramGenreLv1; // ジャンル
}

/**
 * recorded が持つ検索オプションリスト
 */
export interface RecordedSearchOptions {
    channels: RecordedChannelListItem[];
    genres: RecordedGenreListItem[];
}

/**
 * クリーンアップ実行時の対象指定 (省略時は 'all')
 * all: 録画ファイル + ドロップログファイルの両方をクリーンアップする
 * dropLogOnly: ドロップログファイルのみをクリーンアップする (録画実ファイルは削除しない)
 */
export type RecordedCleanupTarget = 'all' | 'dropLogOnly';

/**
 * クリーンアップ実行オプション
 */
export interface RecordedCleanupOption {
    target?: RecordedCleanupTarget; // 省略時は 'all'
}

/**
 * DB 未登録の動画実ファイルの削除候補情報
 */
export interface RecordedCleanupFileCandidates {
    count: number; // 削除候補件数
    sampleFilePaths: string[]; // 代表ファイルパス (先頭数件)
    totalSize?: number; // 削除候補の合計サイズ (byte)
}

/**
 * DB 未登録のドロップログファイルの削除候補情報
 */
export interface RecordedCleanupDropLogCandidates {
    count: number; // 削除候補件数
    sampleFilePaths: string[]; // 代表ファイルパス (先頭数件)
}

/**
 * クリーンアップ削除候補情報 (dry-run 結果)
 */
export interface RecordedCleanupInfo {
    videoFiles: RecordedCleanupFileCandidates;
    dropLogs: RecordedCleanupDropLogCandidates;
}

/**
 * tag 取得オプション
 */
export interface GetRecordedTagOption {
    offset?: number;
    limit?: number;
    name?: string;
    excludeTagId?: RecordedTagId[];
}

/**
 * 保存検索 (advancedSearch 機能フラグ有効時のみ利用可能)
 */
export interface SavedSearchItem {
    id: SavedSearchId;
    name: string;
    query: string;
    isPinned: boolean;
    createdAt: UnixtimeMS;
    updatedAt: UnixtimeMS;
}

export interface SavedSearchItems {
    items: SavedSearchItem[];
    total: number;
}

export interface AddSavedSearchOption {
    name: string;
    query: string;
    isPinned?: boolean;
}

export interface UpdateSavedSearchOption {
    name: string;
    query: string;
    isPinned?: boolean;
}

export interface AddedSavedSearch {
    searchId: SavedSearchId;
}

export interface RecordingPresetSettings {
    parentDirectoryName: string | null;
    directory: string | null;
    recordedFormat: string | null;
    mode1: string | null;
    encodeParentDirectoryName1: string | null;
    directory1: string | null;
    mode2: string | null;
    encodeParentDirectoryName2: string | null;
    directory2: string | null;
    mode3: string | null;
    encodeParentDirectoryName3: string | null;
    directory3: string | null;
    isDeleteOriginalAfterEncode: boolean;
    priority: number;
    conflictPolicy: ConflictPolicy;
    allowEndLack: boolean;
    startMarginSec: number | null;
    endMarginSec: number | null;
    tags: RecordedTagId[];
    finishCommandName?: string | null;
}

export interface RecordingPresetItem {
    id: RecordingPresetId;
    name: string;
    isDefault: boolean;
    settings: RecordingPresetSettings;
    createdAt: UnixtimeMS;
    updatedAt: UnixtimeMS;
}

export interface RecordingPresetItems { items: RecordingPresetItem[]; total: number; }
export interface AddRecordingPresetOption { name: string; isDefault?: boolean; settings: RecordingPresetSettings; }
export interface UpdateRecordingPresetOption { name: string; isDefault?: boolean; settings: RecordingPresetSettings; }
export interface AddedRecordingPreset { presetId: RecordingPresetId; }

/**
 * URL Scheme 情報
 */
export interface URLSchemeInfo {
    ios?: string;
    android?: string;
    mac?: string;
    win?: string;
}

export interface M2TSStreamParam {
    name: string;
    isUnconverted: boolean; // 無変換か
}

// 配信コンテナ種別 (m2tsll は mpegts.js 向け低遅延 MPEG-TS)
export type StreamContainer = 'm2ts' | 'm2tsll' | 'mp4' | 'webm' | 'hls';

export interface StreamVideoParam {
    codec?: string;
    width?: number;
    height?: number;
    bitrate?: number; // kbps
}

export interface StreamAudioParam {
    codec?: string;
    bitrate?: number; // kbps
}

/**
 * クライアントへ���開する id ベースの配信プリセット情報 (cmd は含まない)
 */
export interface ClientStreamProfile {
    id: string;
    name: string;
    container: StreamContainer;
    video?: StreamVideoParam;
    audio?: StreamAudioParam;
    isUnconverted?: boolean;
}

/**
 * クライアントへ公開する id ベースのエンコードプリセット情報 (cmd は含まない)
 */
export interface ClientEncodePreset {
    id: string;
    name: string;
    video?: StreamVideoParam;
    audio?: StreamAudioParam;
}

/**
 * 外部サービスとの接続状態
 */
export interface Status {
    mirakurun: {
        isAlive: boolean; // mirakurun へ接続できているか
        checkedAt: UnixtimeMS; // 接続確認を行った時刻
    };
}

/**
 * ログの出力元プロセス
 */
export type LogProcessType = 'Operator' | 'Service' | 'EPGUpdater';

/**
 * ログファイル情報
 */
export interface LogFileItem {
    id: string;
    process: LogProcessType;
    category: string;
    name: string;
    size: number;
    updatedAt: UnixtimeMS;
    isRotated: boolean;
}

/**
 * ログファイル一覧
 */
export interface LogFiles {
    items: LogFileItem[];
}

/**
 * ログファイルの内容
 */
export interface LogFileContent {
    id: string;
    process: LogProcessType;
    category: string;
    name: string;
    size: number;
    updatedAt: UnixtimeMS;
    isTruncated: boolean;
    lines: string[];
}

/**
 * クライアントが受け取る設定情報
 */
export interface Config {
    aiAssist?: {
        naturalSearch: boolean;
        programSummary: boolean;
        recordedQuestion: boolean;
        destinations?: Partial<Record<AiAssistFeature, string>>;
    };
    cmDetection?: { enabled?: boolean };
    reservationScheduler?: 'legacy' | 'planner';
    socketIOPort: number;
    /**
     * socket.io が Web API と別のポートを使っているか。
     * false ならクライアントはアクセス中のオリジンへそのまま接続する
     */
    useDedicatedSocketIOPort: boolean;
    recordingMargins?: { startMarginSec: number; endMarginSec: number };
    recordingFinishCommandNames?: string[];
    /** 起動時に実測したエンコーダ能力。 */
    hardwareEncoder: {
        configured: 'auto' | 'qsv' | 'nvenc' | 'vce' | 'videotoolbox' | 'software';
        selected: 'qsv' | 'nvenc' | 'vce' | 'videotoolbox' | 'software';
        available: Array<'qsv' | 'nvenc' | 'vce' | 'videotoolbox' | 'software'>;
    };
    ruleSearchCapabilities: { regexp: boolean; caseSensitive: boolean };
    broadcast: BroadcastStatus;
    recorded: string[];
    encode: string[];
    urlscheme: {
        m2ts: URLSchemeInfo;
        video: URLSchemeInfo;
        download: URLSchemeInfo;
    };
    isEnableTSLiveStream: boolean;
    isEnableTSRecordedStream: boolean;
    isEnableEncodedRecordedStream: boolean;
    streamConfig?: {
        live?: {
            ts?: {
                m2ts?: M2TSStreamParam[];
                m2tsll?: string[];
                webm?: string[];
                mp4?: string[];
                hls?: string[];
            };
        };
        recorded?: {
            ts?: {
                webm?: string[];
                mp4?: string[];
                hls?: string[];
                m2tsll?: string[];
            };
            encoded?: {
                webm?: string[];
                mp4?: string[];
                hls?: string[];
                m2tsll?: string[];
            };
        };
    };
    // id ベースの配信プリセット情報 (新形式)。streamConfig と併存 (クライアント未移行のため streamConfig は維持)
    streamProfiles?: {
        live?: ClientStreamProfile[];
        recorded?: {
            ts?: ClientStreamProfile[];
            encoded?: ClientStreamProfile[];
        };
    };
    // id ベースのエンコードプリセット情報 (新形式)。encode と併存 (クライアント未移行のため encode は維持)
    encodePresets?: ClientEncodePreset[];
    kodiHosts?: string[];
    // 段階導入用の機能フラグ。クライアントはこれを見て機能の表示可否を判断する
    featureFlags?: FeatureFlags;
    // 外部録画ファイル取り込みが許可されたディレクトリ名一覧 (featureFlags.externalFileImport が有効な場合のみ意味を持つ)
    importDirs?: string[];
}

export type AiAssistFeature = 'naturalSearch' | 'programSummary' | 'recordedQuestion';

export interface AiAssistOption {
    feature: AiAssistFeature;
    prompt?: string;
    programId?: ProgramId;
    recordedId?: RecordedId;
}

export interface AiAssistPreviewOption extends AiAssistOption {
    previewHash?: string;
}

export interface AiAssistPreview {
    feature: AiAssistFeature;
    destination: string;
    model: string;
    messages: Array<{ role: 'system' | 'user'; content: string }>;
    previewHash: string;
    inputChars: number;
    maxInputChars: number;
    apiKeySent: boolean;
    sentFields: string[];
    notSent: string[];
}

export interface AiAssistRunResult {
    feature: AiAssistFeature;
    text?: string;
    searchOption?: RuleSearchOption;
    citationPositionsMs?: number[];
    promptTokens?: number;
    completionTokens?: number;
}

export interface AiAssistSearchResult {
    searchOption: RuleSearchOption;
    results: ScheduleProgramItem[];
}

export interface AiAssistSearchOption {
    option: RuleSearchOption;
}

/**
 * 段階導入用の機能フラグ
 * サーバ側の FEATURE_FLAG_KEYS (src/model/IConfigFile.ts) と同期させること
 */
export interface FeatureFlags {
    watchHistory?: boolean;
    notifications?: boolean;
    dashboard?: boolean;
    systemSettings?: boolean;
    seriesLibrary?: boolean;
    metadataProviders?: boolean;
    programSeriesMapping?: boolean;
    annictSync?: boolean;
    nextUpPanel?: boolean;
    externalFileImport?: boolean;
    advancedSearch?: boolean;
    updateNotification?: boolean;
    dataBroadcasting?: boolean;
    epgRealtimeSync?: boolean;
}

/**
 * 放送波指定の番組表情報取得オプション
 */
export interface ScheduleOption {
    startAt: UnixtimeMS;
    endAt: UnixtimeMS;
    isHalfWidth: boolean;
    needsRawExtended?: boolean;
    isFree?: boolean;
    GR: boolean;
    BS: boolean;
    CS: boolean;
    SKY: boolean;
    NW1: boolean;
    NW2: boolean;
    NW3: boolean;
    NW4: boolean;
    NW5: boolean;
    NW6: boolean;
    NW7: boolean;
    NW8: boolean;
    NW9: boolean;
    NW10: boolean;
    NW11: boolean;
    NW12: boolean;
    NW13: boolean;
    NW14: boolean;
    NW15: boolean;
    NW16: boolean;
    NW17: boolean;
    NW18: boolean;
    NW19: boolean;
    NW20: boolean;
    NW21: boolean;
    NW22: boolean;
    NW23: boolean;
    NW24: boolean;
    NW25: boolean;
    NW26: boolean;
    NW27: boolean;
    NW28: boolean;
    NW29: boolean;
    NW30: boolean;
    NW31: boolean;
    NW32: boolean;
    NW33: boolean;
    NW34: boolean;
    NW35: boolean;
    NW36: boolean;
    NW37: boolean;
    NW38: boolean;
    NW39: boolean;
    NW40: boolean;
    BS4K: boolean;
    CS4K: boolean;
}

/**
 * チャンネル指定の番組情報取得オプション
 */
export interface ChannelScheduleOption {
    startAt: UnixtimeMS;
    days: number; // 取得日数
    isHalfWidth: boolean;
    needsRawExtended?: boolean;
    isFree?: boolean;
    channelId: ChannelId;
}

export interface BroadcastingScheduleOption {
    time?: UnixtimeMS; // 追加時間 (ms)
    isHalfWidth: boolean;
    // 放送中の番組に加えて次の番組も返すか (視聴画面のチャンネル一覧で「NEXT」を出すために使う)
    includeNextProgram?: boolean;
}

/**
 * 番組表の放送局データ
 */
export interface ScheduleChannleItem {
    id: ChannelId;
    serviceId: ServiceId;
    networkId: NetworkId;
    name: string;
    remoteControlKeyId?: number;
    hasLogoData: boolean;
    channelType: ChannelType;
    type?: number;
    region?: BroadcastRegionItem; // 地上波系のみ。BS / CS / SKY は undefined
    affiliation?: BroadcastAffiliationItem; // 地上波系のみ。BIT 未受信の局は「未分類」になる
}

/**
 * 番組表の番組データ
 */
export interface ScheduleProgramItem {
    id: ProgramId;
    channelId: ChannelId;
    startAt: UnixtimeMS;
    endAt: UnixtimeMS;
    // 放送時間未定 (ARIB の duration = 0xFFFFFF) の番組か。true の場合 endAt は暫定値
    isDurationUndefined?: boolean;
    isFree: boolean;
    source?: string | null;
    gGuide?: GGuideProgramDetail;
    name: string;
    description?: string;
    extended?: string;
    rawExtended?: RawExtended;
    genre1?: ProgramGenreLv1;
    subGenre1?: ProgramGenreLv2;
    genre2?: ProgramGenreLv1;
    subGenre2?: ProgramGenreLv2;
    genre3?: ProgramGenreLv1;
    subGenre3?: ProgramGenreLv2;
    videoType?: ProgramVideoType;
    videoResolution?: ProgramVideoResolution;
    videoStreamContent?: number;
    videoComponentType?: number;
    audioSamplingRate?: ProgramAudioSamplingRate;
    audioComponentType?: number;
    audios?: ProgramAudioInfo[];
}

export interface GGuideProgramDetail {
    ebisId?: string;
    gcn: string;
    eid: string;
    longDesc?: string;
    talents?: string[];
}

export interface GGuideStatus {
    enabled: boolean;
    lastSuccessAt?: UnixtimeMS;
    channelCount: number;
    programCount: number;
    lastError?: string;
}

/**
 * 番組表データ
 */
export interface Schedule {
    channel: ScheduleChannleItem;
    programs: ScheduleProgramItem[];
}

/**
 * 番組検索オプション
 */
export interface ScheduleSearchOption {
    option: RuleSearchOption;
    isHalfWidth: boolean;
    limit?: number;
    /** Toru cache sort is applied before the response limit. */
    toruSort?: 'popularity' | 'toruCount';
    /** Selects national (default) or local Toru metrics for sorting. */
    toruDisplayMode?: 'national' | 'local';
    toruRegionId?: number;
    toruGroupId?: 1 | 2 | 5;
    /** 放送中の番組だけを返す。判定時刻は検索を実行した時刻。ルールの検索条件には保存されない */
    onAirOnly?: boolean;
}

/** Torne キャッシュに収録されている番組のトル数。未取得番組は応答 items に含まれない。 */
export interface ToruCountItem {
    programId: ProgramId;
    /** 全国集計したトル数。地上波は同時ネット局の値を合算、BS / CS は取得値を維持 */
    count: number;
    /** 全国集計に含めた局数。旧 API 応答では省略される */
    stationCount?: number;
    /** この局のトル数。旧 API 応答では省略される */
    localCount?: number;
    /** この局の地域統計による基準値。旧 API 応答では省略される */
    localHighlightBase?: number | null;
    /** この局の地域統計による倍率。旧 API 応答では省略される */
    localRatio?: number | null;
    /** この局の地域統計による人気度。旧 API 応答では省略される */
    localPopularityLevel?: 'normal' | 'many' | 'so-many' | 'festival' | null;
    highlightBase: number | null;
    ratio: number | null;
    popularityLevel: 'normal' | 'many' | 'so-many' | 'festival' | null;
    regionId: number | null;
    groupId: 1 | 2 | 5;
    updatedAt: UnixtimeMS | null;
    stale: boolean;
}

export interface ToruCountsResponse {
    updatedAt: UnixtimeMS | null;
    stale: boolean;
    items: ToruCountItem[];
}

export type ToruReservationStatus = 'unreserved' | 'manual' | 'rule' | 'conflict' | 'skipped' | 'duplicate' | 'recording' | 'recorded' | 'unknown';

export interface ToruReservationSummary {
    status: ToruReservationStatus;
    reserveIds?: ReserveId[];
    recordedIds?: RecordedId[];
    ruleId?: RuleId;
}

/** 番組詳細で選べる局の候補 1 件 (局と番組と予約状態) */
export interface ProgramAlternativeItem {
    channelId: ChannelId;
    program: ScheduleProgramItem;
    relation: 'simulcast' | 'delayed';
    certainty: 'certain' | 'candidate' | null;
    evidence: string | null;
    reservation: ToruReservationSummary;
}

/** 同時放送・遅れネットの候補。番組表に無い番組は空 */
export interface ProgramAlternativesResponse {
    items: ProgramAlternativeItem[];
}

export interface ToruRankingBroadcast {
    program: ScheduleProgramItem;
    toru: ToruCountItem | null;
    reservation: ToruReservationSummary | 'unknown';
}

export interface ToruRankingItem extends ToruRankingBroadcast {
    /** 局間集約が有効で複数局が一致したとき、代表項目と各局の詳細を返す */
    broadcasts?: ToruRankingBroadcast[];
}

export interface ToruRankingResponse {
    total: number;
    items: ToruRankingItem[];
}

export interface ToruStatusResponse {
    enabled: boolean;
    /** ready = 有効で認証情報が揃う / disabled = 無効 / unconfigured = 有効だが認証情報が未設定 */
    setupState: 'ready' | 'disabled' | 'unconfigured';
    updatedAt: UnixtimeMS | null;
    stale: boolean;
    refreshing: boolean;
    regions: number[];
    lastError: string | null;
}

export interface ToruRefreshResponse {
    accepted: boolean;
    refreshing: boolean;
    retryAfterMs: number | null;
}

export interface ProgramThumbnailResponse {
    /** 公式サイトの og:image。取得できなければ null */
    image: string | null;
    /** 公式サイト、なければしょぼいカレンダーの作品ページ。取得できなければ null */
    page: string | null;
}

export interface ToruConnectionTestRequest {
    username?: string;
    password?: string;
    mobileIdAuth?: string;
    userId?: string;
    deviceId?: string;
    version?: string;
}

export interface ToruConnectionTestResponse {
    result: 'success' | 'auth_failed' | 'network_failed';
    reason: 'ok' | 'credentials_rejected' | 'timeout' | 'connection_failed' | 'http_error' | 'invalid_response';
}

/**
 * Encode
 */

/**
 * エンコード情報
 */
export interface AutoEncodeStatus { pending: number; accepted: number; review: number; unknown: boolean; }
export interface EncodeInfo {
    autoHandoff?: AutoEncodeStatus; // counts of recording-finish bundles for this installation, not encoder jobs
    restoreHeld?: boolean; // preserved queue could not be restored; do not treat as idle
    runningItems: EncodeProgramItem[]; // エンコード中
    waitItems: EncodeProgramItem[]; // エンコード待ち
}

export interface EncodeProgramItem {
    id: EncodeId;
    mode: string;
    recorded: RecordedItem;
    percent?: number;
    log?: string;
}

/**
 * エンコード追加オプション
 */
export interface AddEncodeProgramOption {
    recordedId: RecordedId;
    sourceVideoFileId: VideoFileId;
    parentDir: string; // 親ディレクトリ config recorded の name
    directory?: string; // 親ディレクトリ以下のディレクトリ設定
    mode: string; // config encode の name
    removeOriginal: boolean;
}

export interface AddManualEncodeProgramOption {
    recordedId: RecordedId;
    sourceVideoFileId: VideoFileId;
    parentDir?: string; // isSaveSameDirectory が false の場合は必須
    directory?: string;
    isSaveSameDirectory?: boolean; // ソースビデオファイルと同じ場所に保存する
    mode: string; // config encode の name
    removeOriginal: boolean;
}

/**
 * 再生する音声トラックの指定子
 * 'main' = 主音声 (既定) / 'sub' = デュアルモノラルの副音声 / 数字文字列 = 音声 ES のインデックス /
 * 'all' = 主音声・副音声を両方含める (tsreadex 正規化済みの m2tsll で有効。それ以外は 'main' と同じ扱い)
 */
export type AudioTrackSpecifier = string;

/**
 * ライブストリームオプション
 */
export type PlaybackDiagnosticOrigin = 'tuner' | 'upstream' | 'source' | 'encoder' | 'packager' | 'server' | 'network' | 'client' | 'jikkyo' | 'dlna';
export type PlaybackDiagnosticSeverity = 'info' | 'warning' | 'error';
export type PlaybackDiagnosticCertainty = 'confirmed' | 'likely' | 'unknown';
/** 再生診断のエラーコード (次世代基盤指示書 §32 + 配信の経過を表す情報コード) */
export type PlaybackErrorCode =
    // チューナー・上流
    | 'TUNER_BUSY'
    | 'TUNER_OPEN_FAILED'
    | 'BONDRIVER_NO_RESPONSE'
    | 'CHANNEL_TUNE_FAILED'
    | 'UPSTREAM_UNREACHABLE'
    | 'SOURCE_NO_DATA'
    | 'SOURCE_STALLED'
    | 'SOURCE_SCRAMBLED'
    | 'SOURCE_TS_ERROR'
    | 'SOURCE_DROP_DETECTED'
    | 'SOURCE_NO_VIDEO'
    | 'SOURCE_NO_AUDIO'
    // エンコード・配信
    | 'ENCODER_START_FAILED'
    | 'ENCODER_EXIT'
    | 'ENCODER_STALLED'
    | 'ENCODER_TOO_SLOW'
    | 'GPU_ENCODER_UNAVAILABLE'
    | 'STREAM_LIMIT_REACHED'
    | 'HLS_PACKAGING_FAILED'
    | 'HLS_SEGMENT_TIMEOUT'
    | 'SERVER_STORAGE_ERROR'
    | 'SERVER_RESOURCE_EXHAUSTED'
    // 端末・通信経路
    | 'CLIENT_CODEC_UNSUPPORTED'
    | 'CLIENT_MSE_ERROR'
    | 'CLIENT_DECODE_ERROR'
    | 'CLIENT_VIDEO_STALLED'
    | 'CLIENT_BUFFER_UNDERRUN'
    | 'CLIENT_AUTOPLAY_BLOCKED'
    | 'NETWORK_OFFLINE'
    | 'NETWORK_TIMEOUT'
    | 'NETWORK_BANDWIDTH_LOW'
    | 'PROXY_CONNECTION_LOST'
    | 'AUTH_SESSION_EXPIRED'
    // DLNA・実況
    | 'DLNA_DEVICE_OFFLINE'
    | 'DTCP_AUTH_FAILED'
    | 'DTCP_CREDENTIALS_INVALID'
    | 'DTCP_CREDENTIALS_REQUIRED'
    | 'JIKKYO_CONNECTION_FAILED'
    | 'JIKKYO_RENDER_STALLED'
    // 配信の経過 (情報)
    | 'STREAM_STARTED'
    | 'STREAM_FIRST_OUTPUT'
    | 'STREAM_STOPPED'
    | 'CLIENT_HEALTH';
export interface PlaybackDiagnosticEvent {
    playbackSessionId: string;
    generation: number;
    streamId: number | null;
    backendId: string | null;
    sequence: number;
    timestamp: number;
    origin: PlaybackDiagnosticOrigin;
    severity: PlaybackDiagnosticSeverity;
    certainty: PlaybackDiagnosticCertainty;
    errorCode: PlaybackErrorCode;
    message: string;
    detail?: Record<string, string | number | boolean | null>;
    recoverable: boolean;
    retryable: boolean;
    resolved: boolean;
}
export interface PlaybackSessionSnapshot {
    playbackSessionId: string;
    generation: number;
    streamId: number | null;
    active: boolean;
    diagnostics: PlaybackDiagnosticEvent[];
}
export interface PlaybackSessionGeneration { playbackSessionId: string; generation: number }
export interface PlaybackClientHealth {
    generation: number;
    detail: Record<string, number | boolean | null>;
}

export interface LiveStreamOption {
    playbackSession?: PlaybackSessionGeneration;
    channelId: ChannelId;
    mode?: number; // config 設定 (旧形式 index)。profile 未指定時は必須
    profile?: string; // config 設定 (新形式 StreamProfile.id)。指定時は mode より優先される
    audioTrack?: AudioTrackSpecifier; // 再生する音声トラック (省略時は主音声)
    disableLiveTimeshift?: boolean; // ネイティブ側など、ライブシーク UI が無いクライアントはディスク保持窓を使わない
}

export interface RecordedStreamOption {
    playbackSession?: PlaybackSessionGeneration;
    videoFileId: VideoFileId;
    playPosition: number; // 再生位置 (秒。小数可。ストリーム開始時に0以上の整数秒へ切り捨て)
    mode?: number; // config 設定 (旧形式 index)。profile 未指定時は必須
    profile?: string; // config 設定 (新形式 StreamProfile.id)。指定時は mode より優先される
    audioTrack?: AudioTrackSpecifier; // 再生する音声トラック (省略時は主音声)
}

/** 音声専用配信の設定 (画質プロファイルには依存しない) */
export type AudioOnlyBitrate = 64 | 96 | 128 | 192;
export interface LiveAudioStreamOption {
    playbackSession?: PlaybackSessionGeneration;
    channelId: ChannelId;
    audioTrack?: AudioTrackSpecifier;
    bitrate?: AudioOnlyBitrate;
}
export interface RecordedAudioStreamOption {
    playbackSession?: PlaybackSessionGeneration;
    videoFileId: VideoFileId;
    playPosition: number;
    audioTrack?: AudioTrackSpecifier;
    bitrate?: AudioOnlyBitrate;
}

export interface SourceCapabilities {
    transport?: 'mpegts' | 'mmt-tlv' | 'mp4' | 'other';
    codec: 'mpeg2' | 'h264' | 'hevc' | 'av1' | 'unknown';
    width?: number;
    height?: number;
    bitDepth?: 8 | 10 | 12;
    scan: 'interlaced' | 'progressive' | 'unknown';
    frameRate?: number;
    fieldOrder?: 'tff' | 'bff' | 'unknown';
    colorPrimaries?: 'bt709' | 'bt2020' | 'unknown';
    transfer?: 'bt709' | 'hlg' | 'pq' | 'unknown';
    hdr: 'sdr' | 'hlg' | 'pq' | 'unknown';
    sourceClass: 'legacy-broadcast' | 'bs4k' | 'generic' | 'unknown';
    confidence: 'high' | 'medium' | 'low';
}

export interface PlaybackProfile {
    id: string;
    // 画質の役割。auto / original / original-mpeg2 / original-hevc など。表示ラベルの引き当てに使う。該当しないプリセットは null
    role: string | null;
    label: string;
    detail: string;
    available: true;
    builtin: boolean;
    legacy: boolean;
    modes: Partial<Record<'m2ts' | 'm2tsll' | 'mp4' | 'webm' | 'hls' | 'original', number>>;
    // 映像 bitrate (kbps)。自動画質 fallback の実効帯域判定に使う
    videoBitrate?: number;
    // 出力映像コーデック。同じ role のプリセットが複数あるとき (HEVC 版 / AVC 版) の区別に使う
    videoCodec?: 'copy' | 'h264' | 'hevc';
    // stream はサーバー配信、mpeg2toh264 は MPEG-2 TS の端末変換
    delivery: 'stream' | 'mpeg2toh264';
    // コンテナ別に「主音声・副音声を再接続無しで同時配信できるか」。
    // true の場合、クライアントは audioTrack=all で開き、独立 ES は mpegts.js の
    // switchPrimaryAudio() / switchSecondaryAudio()、デュアルモノラルは Web Audio API
    // で再接続無しに音声を切り替える。
    // m2tsll (tsreadex 経由)、複数音声を持つ in-memory HLS、HEVC 元 TS の profile で true になりうる
    embeddedAudioSwitch?: Partial<Record<'m2ts' | 'm2tsll' | 'mp4' | 'webm' | 'hls' | 'original', boolean>>;
}

export type PlaybackContainer = 'm2ts' | 'm2tsll' | 'mp4' | 'webm' | 'hls' | 'original' | 'normal';

export interface PlaybackOptions {
    source: SourceCapabilities;
    recommended: { id: string; resolvedId: string; label: string; reason: string; fallbackChain: string[] };
    profiles: PlaybackProfile[];
    options: { hdr: string[]; correction: string[] };
}

/**
 * 録画ファイルに埋め込まれたチャプター 1 件
 */
export interface VideoChapter {
    id: number;
    startAt: number; // 開始位置 (秒)
    endAt: number; // 終了位置 (秒)
    title: string | null;
}

/**
 * 録画ファイルのチャプター一覧
 */
export interface VideoChapters {
    chapters: VideoChapter[];
}

/** 10秒刻みの縮小画像を並べたシーンサーチ用タイル */
export interface VideoSceneSearch {
    version: 1;
    intervalSeconds: 10;
    frameWidth: 320;
    frameHeight: 180;
    columns: number;
    rows: number;
    frameCount: number;
    timestamps: number[];
    tileUrl: string;
}

/**
 * 録画ファイルの音声トラック 1 件
 * 実 AAC がデュアルモノラルの ES だけ主音声・副音声の 2 件へ展開される
 */
export interface VideoAudioTrack {
    track: AudioTrackSpecifier; // ストリーム API の audioTrack へ渡す指定子
    name: string;
    streamIndex: number;
    isDualMono: boolean;
    codec: string | null;
    language: string | null;
    channels: number | null;
}

/**
 * 録画ファイルの音声トラック一覧
 */
export interface VideoAudioTracks {
    /** ライブで音声情報を取得できたか。旧サーバーと録画では省略する。 */
    known?: boolean;
    tracks: VideoAudioTrack[];
}
/**
 * ライブストリーム情報
 */
export interface LiveStreamInfoItem {
    streamId: StreamId;
    type: StreamType;
    mode: number;
    isEnable: boolean;
    channelId: ChannelId;
    name: string;
    startAt: UnixtimeMS;
    endAt: UnixtimeMS;
    // 放送時間未定 (ARIB の duration = 0xFFFFFF) の番組か。true の場合 endAt は暫定値
    isDurationUndefined?: boolean;
    description?: string;
    extended?: string;
    rawExtended?: RawExtended;
    // 配信中の映像の放送時刻 (TS の TDT / TOT 由来)。実況コメントの遅延補正に使う
    broadcastTime?: StreamBroadcastTime;
}

/**
 * 配信中の映像の放送時刻
 */
export interface StreamBroadcastTime {
    // TDT / TOT が示す放送時刻 (UnixTime ms)
    time: UnixtimeMS;
    // その TDT / TOT をサーバが受信した時刻 (UnixTime ms)
    receivedAt: UnixtimeMS;
}

/**
 * ビデオファイルストリーム情報
 */
export interface VideoFileStreamInfoItem extends LiveStreamInfoItem {
    videoFileId: VideoFileId;
    recordedId: RecordedId;
}

/**
 * アップロードするビデオ情報
 */
export interface UploadVideoFileOption {
    // 紐付ける recorded id。省略した場合は TS を解析して番組情報を自動作成する (fileType が ts のときのみ)
    recordedId?: RecordedId;
    parentDirectoryName: string; // 保存先ディレクトリ名
    subDirectory?: string; // 保存先サブディレクトリ
    viewName: string; // UI 上での表示名
    fileType: VideoFileType; // ファイルタイプ
    file?: File; // ファイル
    localFilePath?: string; // サーバー上のファイルパス (file の代わりに指定する。importDirs 配下のみ許可、指定ファイルは録画ディレクトリへ移動される)
}

export interface UploadVideoFileResult {
    // 紐付けた録画番組 (自動作成した場合は新しい id)
    recordedId: RecordedId;
}

/**
 * 新規追加する録画番組情報
 */
export interface CreateNewRecordedOption {
    // TS の networkId/serviceId/eventId から得た Mirakurun program ID
    programId?: ProgramId;
    ruleId?: RuleId;
    channelId: ChannelId;
    startAt: UnixtimeMS;
    endAt: UnixtimeMS;
    name: string;
    description?: string;
    extended?: string;
    genre1?: ProgramGenreLv1;
    subGenre1?: ProgramGenreLv2;
    genre2?: ProgramGenreLv1;
    subGenre2?: ProgramGenreLv2;
    genre3?: ProgramGenreLv1;
    subGenre3?: ProgramGenreLv2;
    // 映像・音声情報 (TS の component_descriptor / audio_component_descriptor 由来)
    videoType?: ProgramVideoType;
    videoResolution?: ProgramVideoResolution;
    videoStreamContent?: number;
    videoComponentType?: number;
    audioSamplingRate?: ProgramAudioSamplingRate;
    audioComponentType?: number;
}

/**
 * ストリーム情報
 */
export interface StreamInfo {
    items: (LiveStreamInfoItem | VideoFileStreamInfoItem)[];
}

/**
 * ディスク使用情報
 */
export interface DiskUsage {
    available: number;
    used: number;
    total: number;
}

/**
 * ディスク使用状況 + 名称
 */
export interface StorageItem extends DiskUsage {
    name: string;
    status?: 'available' | 'unavailable';
    unavailableReason?: 'mount' | 'probe';
    publicationPendingCount?: number;
    publicationReceiptCount?: number;
    publicationReclaimReceipt?: {
        id: number;
        recordedId: number;
        videoFileId: number;
        sha256: string;
        state: 'retained' | 'reclaiming' | 'reclaimed' | 'review-retained' | 'review-missing' | 'republished';
        reviewedAt?: number;
        republishReceiptId?: number;
        verifiedAt: number;
        size: number;
        inspection?: { source: 'matched' | 'missing' | 'changed' | 'unavailable'; destination: 'matched' | 'missing' | 'changed' | 'unavailable' };
    };
    reservedEstimatedSize?: number;
    firstShortfallReserveId?: ReserveId;
    firstShortfallReserveStartAt?: UnixtimeMS;
    firstShortfallReserveName?: string;
}

/**
 * ディスク情報
 */
export interface StorageInfo {
    items: StorageItem[];
    retiredRecordingReferences?: { all: boolean; recordedIds: number[]; journalUnavailable?: boolean };
}

/**
 * 外部録画ファイル取り込みモード
 * register: 元ファイルを移動せず登録のみ行う / move: 録画ディレクトリへ移動する
 */
export type ImportMode = 'register' | 'move';

/**
 * 重複する録画が見つかった場合の挙動
 * skip: 取り込まない / add: 既存録画に video file を追加する / newRecorded: 別録画として新規登録する
 */
export type ImportDuplicateAction = 'skip' | 'add' | 'newRecorded';

/**
 * 外部録画ファイル取り込みのディレクトリスキャンオプション
 */
export interface ImportScanOption {
    importDirName: string; // config.importDirs で定義したディレクトリ名
    subPath?: string; // importDirName 配下のサブパス (省略時はルート)
    recursive?: boolean; // サブディレクトリも走査するか (既定 true)
    analyze?: boolean; // TS 解析・重複判定を行い番組情報を推定するか (既定 true)。false ならファイルの列挙だけを行う
}

/**
 * スキャンで見つかった取り込み候補ファイル 1 件分
 */
export interface ImportScanResultItem {
    filePath: string; // 実ファイルパス (importDirs 配下であることを検証済み)
    fileName: string;
    size?: number;
    estimatedName?: string;
    estimatedChannelName?: string;
    estimatedChannelId?: ChannelId;
    estimatedStartAt?: number;
    estimatedEndAt?: number;
    // 推定に使った情報源 (ts = TS の PSI/SI, programTxt = .program.txt, fileName = ファイル名)
    estimatedSource?: ImportEstimatedSource;
    // TS の PSI/SI から取れた値
    tsServiceName?: string;
    tsEventName?: string;
    tsNetworkId?: number;
    tsServiceId?: number;
    hasProgramTxt: boolean;
    hasErr: boolean;
    dropCount?: number;
    scramblingCount?: number;
    duplicateRecordedIds?: RecordedId[];
    // 強い一致で自動追加する既存録画。弱い一致の場合は設定されない
    matchedRecordedId?: RecordedId;
    // 既存 video_file と実パスが一致した場合の登録済み情報
    alreadyImportedVideoFileId?: VideoFileId;
    alreadyImportedRecordedId?: RecordedId;
}

/**
 * 取り込み候補の推定に使った情報源
 */
export type ImportEstimatedSource = 'ts' | 'programTxt' | 'fileName';

/**
 * 取り込みフォルダー 1 件ぶんの監視状況
 */
export interface ImportWatchDirStatus {
    name: string;
    path: string;
    accessible: boolean;
    watching: boolean;
    candidateCount: number | null;
    trackedCount: number;
    missingCount: number;
}

/**
 * 取り込みフォルダーの自動監視の状況
 */
export interface ImportWatchStatus {
    enabled: boolean;
    intervalSec: number;
    realtime: boolean;
    onMissing: 'mark' | 'delete';
    missingGraceSec: number;
    onDirRemoved: 'keep' | 'delete';
    scanning: boolean;
    lastScanStartedAt: number | null;
    lastScanFinishedAt: number | null;
    lastScanDurationMs: number | null;
    lastScanImported: number;
    lastScanFailed: number;
    lastScanMarkedMissing: number;
    lastScanMarkedDetached: number;
    lastScanRestored: number;
    lastScanDeleted: number;
    lastScanError: string | null;
    nextScanAt: number | null;
    dirs: ImportWatchDirStatus[];
}

/**
 * 手動の再走査の結果
 */
export interface ImportWatchScanResult {
    // 走査を始めたら true。すでに走査中なら false
    started: boolean;
}

/**
 * 取り込み済みの外部ファイルの状態 (null は正常)
 */
export type ImportedItemStatus = 'missing' | 'detached';

/**
 * 取り込み済みの外部ファイル 1 件
 */
export interface ImportedItem {
    videoFileId: VideoFileId;
    recordedId: RecordedId;
    dirName: string;
    filePath: string;
    name: string;
    size: number;
    status: ImportedItemStatus | null;
    statusAt: number | null;
    // 録画の番組情報 (取得できたときだけ)
    recordedName?: string;
    channelId?: ChannelId;
    startAt?: number;
}

/**
 * 取り込み済みの外部ファイルの一覧
 */
export interface ImportedItems {
    items: ImportedItem[];
    // 絞り込み後の総数
    total: number;
    // 状態ごとの件数 (絞り込み前)
    counts: {
        all: number;
        ok: number;
        missing: number;
        detached: number;
    };
}

/**
 * 取り込みディレクトリスキャン結果
 */
export interface ImportScanResult {
    items: ImportScanResultItem[];
}

/**
 * 取り込み登録 1 件分のオプション
 */
export interface ImportRegisterItem {
    filePath: string; // スキャン結果で取得した実ファイルパス
    channelId: ChannelId;
    name: string;
    startAt: number;
    endAt?: number;
    parentDirectoryName: string;
    subDirectory?: string;
    fileType: VideoFileType;
    mode?: ImportMode;
    /** 未指定なら同一番組の強一致で既存録画へ追加、それ以外は新規作成。指定時は自動判定より優先 */
    duplicateAction?: ImportDuplicateAction;
    duplicateRecordedId?: RecordedId;
    ruleId?: RuleId;
    genre1?: ProgramGenreLv1;
    subGenre1?: ProgramGenreLv2;
}

/**
 * 外部録画ファイル取り込み登録オプション
 */
export interface ImportRegisterOption {
    items: ImportRegisterItem[];
}

/**
 * 取り込みジョブ開始結果
 */
export interface ImportJobStartResult {
    jobId: string;
}

/**
 * 取り込みジョブ内の 1 ファイル分の結果
 */
export interface ImportJobResultItem {
    localFilePath: string;
    imported: boolean;
    skipped?: boolean;
    recordedId?: RecordedId;
    name?: string;
    error?: string;
}

/**
 * 取り込みジョブの進捗状況
 */
export interface ImportJobStatus {
    jobId: string;
    total: number;
    done: number;
    successCount: number;
    failedCount: number;
    skippedCount: number;
    isRunning: boolean;
    results: ImportJobResultItem[];
}

/**
 * バージョン情報
 */
export interface VersionInfo {
    version: string;
}

/**
 * シリーズ id
 */
export type SeriesId = number;

/**
 * 放送種別
 */
export type SeriesAirType = 'first' | 'rerun' | 'delayed' | 'unknown';

export type SeriesSortKey = 'updatedAt' | 'title' | 'firstAiredAt' | 'lastAiredAt' | 'recordedCount' | 'totalFileSize';

export interface SeriesSeasonItem {
    seasonYear: number;
    seasonName: string;
    count: number;
}

/**
 * 今期番組のカレンダーの 1 件 (シリーズ 1 つ)
 */
export interface SeasonCalendarEntry {
    seriesId: number;
    title: string;
    // 0 = 月曜 ... 6 = 日曜 (JST の放送日)。放送予定が無ければ null
    weekday: number | null;
    // 24 時間制の表示 (05:00〜28:59)。例: '25:30'
    timeLabel: string | null;
    // 代表の放送局。特定できなければ null (局不明)
    channelId: number | null;
    channelName: string | null;
    recordedCount: number;
    missingEpisodeCount: number;
    hasImage: boolean;
}

export interface SeasonCalendarDay {
    weekday: number;
    entries: SeasonCalendarEntry[];
}

/**
 * 今期番組のカレンダー
 */
export interface SeasonCalendar {
    season: {
        seasonYear: number;
        seasonName: 'WINTER' | 'SPRING' | 'SUMMER' | 'AUTUMN';
    };
    // 月曜から日曜までの 7 件
    days: SeasonCalendarDay[];
    // 放送局が特定できない・放送予定が無いシリーズ
    unknownChannel: SeasonCalendarEntry[];
}

/**
 * 新番組の候補 (番組表の [新] または保存済みの初回放送。作品ごとに 1 件)
 */
export interface NewProgramCandidate {
    // 表示名 (番組名の正規化後)
    title: string;
    // ルール作成の検索語 (title と同じ)
    keyword: string;
    // 代表の放送の放送局
    channelId: ChannelId;
    // 局名が引けないときは null
    channelName: string | null;
    // 代表の放送開始時刻 (ms)
    startAt: UnixtimeMS;
    // 番組表の番組 ID (番組表由来のとき)
    programId: number | null;
    // 保存済みのシリーズ ID (初回放送由来のとき)
    seriesId: number | null;
    sources: ('marker' | 'syobocal')[];
}

/**
 * 新番組の候補の一覧
 */
export interface NewProgramList {
    windowFrom: UnixtimeMS;
    windowTo: UnixtimeMS;
    items: NewProgramCandidate[];
}

/**
 * シリーズ一覧項目
 */
export interface SeriesListItem {
    id: SeriesId;
    title: string;
    normalizedTitle: string;
    mediaType: string;
    preferredChannelId: ChannelId | null;
    updatedAt: UnixtimeMS;
    // 読み仮名 (あいうえお順の並べ替えに使用)
    titleKana?: string | null;
    // 放送クール
    seasonYear?: number | null;
    seasonName?: 'WINTER' | 'SPRING' | 'SUMMER' | 'AUTUMN' | null;
    // クールの出所 (dictionary: 作品辞書 / estimated: 録画日時からの推測 / manual: 手動設定)
    seasonSource?: 'dictionary' | 'estimated' | 'manual' | null;
    // 表示名の出所 (dictionary: 作品辞書の正式タイトルへ同期済み / manual: 手動設定で自動同期の対象外)
    titleSource?: 'dictionary' | 'manual' | null;
    // 録画件数・合計ファイルサイズ (バイト)
    recordedCount: number;
    totalFileSize: number;
    // 初回 / 最終録画日時
    firstAiredAt?: UnixtimeMS | null;
    lastAiredAt?: UnixtimeMS | null;
    // 未視聴の録画件数
    unwatchedCount: number;
    // 放送予定総話数 (不明なら null)
    totalEpisodes?: number | null;
    // 欠番の話数と、同一話数が複数録画されている件数
    missingEpisodeCount: number;
    duplicateEpisodeCount: number;
    // 直近の録画から放送中と推定されるか
    isOnAir: boolean;
    // アイキャッチ画像 (GET /api/series/{id}/image) が取得できるか
    hasImage: boolean;
    // 画像の出所 ('annict': 作品辞書の画像 / 'thumbnail': 録画から生成したサムネイル)
    imageSource?: 'annict' | 'thumbnail' | null;
    // 画像の著作権表記 (imageSource が 'annict' のときのみ入る)
    imageCopyright?: string | null;
    // シリーズの出所 ('dictionary': 外部の作品辞書由来 / 'local': 録画タイトルから作られた)
    origin: SeriesOrigin;
}

/**
 * シリーズの出所 ('dictionary': しょぼいカレンダー / Annict / Wikidata の ID を持つ / 'local': 録画タイトルから作られた)
 */
export type SeriesOrigin = 'dictionary' | 'local';

/**
 * マージ候補の一致種別
 * 'exact': 正規化タイトルが完全一致 / 'prefix': 候補が対象タイトルで始まる /
 * 'contained': 対象が候補タイトルで始まる / 'partial': 先頭の一部だけ一致
 */
export type SeriesMergeMatchType = 'exact' | 'prefix' | 'contained' | 'partial';

/**
 * マージ候補
 */
export interface SeriesMergeCandidate {
    seriesId: SeriesId;
    title: string;
    normalizedTitle: string;
    origin: SeriesOrigin;
    recordedCount: number;
    seasonYear?: number | null;
    seasonName?: 'WINTER' | 'SPRING' | 'SUMMER' | 'AUTUMN' | null;
    matchType: SeriesMergeMatchType;
    // 正規化タイトルの共通接頭辞の文字数
    commonPrefixLength: number;
}

/**
 * マージ候補一覧
 */
export interface SeriesMergeCandidateResult {
    // マージ元 (統合される側) のシリーズ
    seriesId: SeriesId;
    title: string;
    normalizedTitle: string;
    origin: SeriesOrigin;
    candidates: SeriesMergeCandidate[];
}

/**
 * シリーズ一覧
 */
export interface SeriesListResult {
    items: SeriesListItem[];
    total: number;
}

/**
 * シリーズに紐づく録画
 */
export interface SeriesRecordedRow {
    recordedId: RecordedId;
    channelId: ChannelId;
    channelName: string | null;
    recordedTitle: string;
    startAt: UnixtimeMS;
    endAt: UnixtimeMS;
    episodeId: number | null;
    seasonNumber: number | null;
    episodeNumber: number | null;
    episodeLabel: string | null;
    episodeTitle: string | null;
    // 放送回コメント (しょぼいカレンダーの ProgComment 由来、または画面から編集したもの)
    episodeComment?: string | null;
    // 話数共通コメントの出所 (dictionary: 放送予定から取得 / manual: 画面から編集)
    episodeCommentSource?: 'dictionary' | 'manual' | null;
    // 録画が指す放送回 (放送回が無い録画は null)
    broadcastId?: number | null;
    // 放送回コメント (しょぼいカレンダーの ProgComment。手動確定の値があればそれ)
    broadcastComment?: string | null;
    airType: string;
    confidence: number;
}

/**
 * シリーズ詳細
 */
export interface SeriesDetail extends SeriesListItem {
    // 作品コメント (しょぼいカレンダーの TitleItem.Comment 由来、または画面から編集したもの)
    comment?: string | null;
    // 作品コメントの出所 (dictionary: 作品辞書から取得 / manual: 画面から編集)
    commentSource?: 'dictionary' | 'manual' | null;
    externalIds: {
        syobocalTid: number | null;
        annictId: string | null;
        wikidataQid: string | null;
        tmdbId: number | null;
    };
    channels: Array<{ channelId: ChannelId; channelName: string | null; count: number }>;
    continuity: {
        missingEpisodes: Array<{ seasonNumber: number; episodeNumber: number }>;
        duplicateEpisodes: Array<{
            seasonNumber: number;
            episodeNumber: number;
            recordedIds: number[];
            channelIds: number[];
        }>;
        unknownEpisodeRecordedIds: number[];
    };
    recorded: SeriesRecordedRow[];
}

/**
 * 録画のシリーズ割当情報
 */
export interface SeriesMappingValue {
    recordedId: RecordedId;
    recordedTitle: string;
    seriesId: SeriesId;
    seriesTitle: string;
    episodeId: number | null;
    seasonNumber: number | null;
    episodeNumber: number | null;
    // 作品辞書から引けたサブタイトル
    episodeTitle?: string | null;
    // 話数共通コメント (旧データ。新規の録画は broadcastComment を使う)
    episodeComment?: string | null;
    // 話数共通コメントの出所 (dictionary: 放送予定から取得 / manual: 画面から編集)
    episodeCommentSource?: 'dictionary' | 'manual' | null;
    // 録画が指す放送回 (放送回が無い録画は null)
    broadcastId?: number | null;
    // 放送回コメント (しょぼいカレンダーの ProgComment。手動確定の値があればそれ)
    broadcastComment?: string | null;
    airType: string;
    matchMethod: string;
    confidence: number;
    manualLock: boolean;
}

/**
 * シリーズ手動割当のリクエストボディ
 */
export interface UpdateSeriesMappingOption {
    seriesId?: number;
    seriesTitle?: string;
    seasonNumber?: number;
    episodeNumber?: number | null;
    airType?: SeriesAirType;
    learnAlias?: boolean;
}

/**
 * シリーズ割当の一括更新 1 件分。
 * 省略した項目は現在の値を維持する (話数だけ・放送種別だけの更新ができる)
 */
export interface BulkSeriesMappingItem {
    recordedId: RecordedId;
    seasonNumber?: number;
    episodeNumber?: number | null;
    airType?: SeriesAirType;
}

/**
 * シリーズ割当の一括更新リクエストボディ
 */
export interface BulkUpdateSeriesMappingOption {
    items: BulkSeriesMappingItem[];
    // 正規化タイトル → シリーズの対応を辞書に学習させるか (既定 false)
    learnAlias?: boolean;
}

/**
 * シリーズ割当の一括更新結果
 */
export interface BulkUpdateSeriesMappingResult {
    updated: number;
    failed: Array<{ recordedId: RecordedId; message: string }>;
}

/**
 * 未確定候補
 */
export interface SeriesPendingMatchCandidate {
    seriesId: SeriesId;
    seriesTitle: string;
    score: number;
}

/**
 * 未確定キューの1件
 */
export interface SeriesPendingMatchItem {
    id: number;
    recordedId: RecordedId;
    recordedTitle: string;
    normalizedTitle: string;
    channelId: ChannelId;
    candidates: SeriesPendingMatchCandidate[];
    reason: 'ambiguous' | 'source-unavailable';
    createdAt: UnixtimeMS;
}

/**
 * 未確定キュー一覧
 */
export interface SeriesPendingListResult {
    items: SeriesPendingMatchItem[];
    total: number;
}

/**
 * シリーズマージのリクエストボディ
 */
export interface MergeSeriesOption {
    // 統合元。単体指定 (fromSeriesId) と複数指定 (fromSeriesIds) のどちらでもよい
    fromSeriesId?: SeriesId;
    fromSeriesIds?: SeriesId[];
    toSeriesId: SeriesId;
}

/**
 * シリーズマージ結果
 */
export interface MergeSeriesResult {
    movedLinkCount: number;
    // 統合して削除したシリーズ数
    mergedSeriesCount: number;
}

/**
 * シリーズ分割のリクエストボディ
 */
export interface SplitSeriesOption {
    recordedIds: RecordedId[];
    newTitle: string;
}

/**
 * シリーズ分割結果
 */
export interface SplitSeriesResult {
    seriesId: SeriesId;
    title: string;
}

/**
 * 録画が 0 件のシリーズ 1 件
 */
export interface EmptySeriesItem {
    seriesId: SeriesId;
    title: string;
    normalizedTitle: string;
    origin: SeriesOrigin;
    // このシリーズを指しているエイリアス辞書の件数 (削除すると一緒に消える)
    aliasCount: number;
    // このシリーズに登録されているエピソード数 (削除すると一緒に消える)
    episodeCount: number;
    seasonYear?: number | null;
    seasonName?: 'WINTER' | 'SPRING' | 'SUMMER' | 'AUTUMN' | null;
    createdAt: UnixtimeMS;
    updatedAt: UnixtimeMS;
}

/**
 * 録画が 0 件のシリーズ一覧
 */
export interface EmptySeriesListResult {
    total: number;
    items: EmptySeriesItem[];
}

/**
 * 録画が 0 件のシリーズ削除のリクエストボディ
 */
export interface DeleteEmptySeriesOption {
    // 削除対象のシリーズ id。省略した場合は録画 0 件のシリーズをすべて削除する
    seriesIds?: SeriesId[];
}

/**
 * 録画が 0 件のシリーズ削除結果
 */
export interface DeleteEmptySeriesResult {
    deletedSeriesCount: number;
    // 一緒に削除したエイリアス辞書の件数
    deletedAliasCount: number;
    // 一緒に削除したエピソード数
    deletedEpisodeCount: number;
}

/**
 * 作品辞書 (しょぼいカレンダー / Annict / Wikidata) の検索結果 1 件
 */
export interface DictionaryWorkItem {
    title: string;
    titleKana?: string | null;
    syobocalTid?: number | null;
    annictId?: number | null;
    wikidataQid?: string | null;
    tmdbId?: number | null;
    seasonYear?: number | null;
    seasonName?: 'WINTER' | 'SPRING' | 'SUMMER' | 'AUTUMN' | null;
    totalEpisodes?: number | null;
    // どの辞書で確定したか
    source: 'syobocal' | 'annict' | 'wikidata';
    // 照合の種別
    matchType: 'exact' | 'contain' | 'prefix';
    // すでにローカルにあるシリーズの id (未登録なら null)
    seriesId?: SeriesId | null;
}

/**
 * 作品辞書の横断検索結果
 */
export interface DictionaryWorkSearchResult {
    total: number;
    items: DictionaryWorkItem[];
}

/**
 * 辞書の作品からシリーズを作るリクエストボディ
 */
export interface CreateSeriesFromDictionaryOption {
    syobocalTid?: number | null;
    annictId?: number | null;
    wikidataQid?: string | null;
}

/**
 * 辞書からのシリーズ作成結果
 */
export interface CreateSeriesFromDictionaryResult {
    seriesId: SeriesId;
    title: string;
    // 新規作成した場合 true。既存シリーズを再利用した場合 false
    created: boolean;
}

/**
 * シリーズエイリアス辞書の1件
 */
export interface SeriesAliasItem {
    id: number;
    normalizedTitle: string;
    seriesId: SeriesId;
    seriesTitle: string;
    // 学習元 ('manual': 手動修正 / 'llm': LLM 抽出を検証して自動学習)
    source: string;
    createdAt: UnixtimeMS;
}

/**
 * エイリアス辞書の付け替えリクエストボディ。
 * seriesId を優先し、無ければ seriesTitle でシリーズを検索/作成する。
 * 付け替えた辞書は手動修正扱い (source: 'manual') になる
 */
export interface UpdateSeriesAliasOption {
    seriesId?: SeriesId;
    seriesTitle?: string;
}

/**
 * エイリアス辞書の一括編集 1 件分
 */
export interface BulkSeriesAliasItem extends UpdateSeriesAliasOption {
    aliasId: number;
    // true の場合は付け替えではなく辞書から削除する
    remove?: boolean;
}

/**
 * エイリアス辞書の一括編集リクエストボディ
 */
export interface BulkUpdateSeriesAliasOption {
    items: BulkSeriesAliasItem[];
}

/**
 * エイリアス辞書の一括編集結果
 */
export interface BulkUpdateSeriesAliasResult {
    updated: number;
    removed: number;
    failed: Array<{ aliasId: number; message: string }>;
}

/**
 * 既存録画のシリーズ化バックフィル開始オプション
 */
export interface SeriesBackfillOption {
    // true の場合 DB を変更せずマッチ結果のプレビューのみ行う
    dryRun?: boolean;
    // 1 回に処理する録画件数 (省略時はデフォルト値)
    chunkSize?: number;
    // true の場合、前回の再開位置を破棄して先頭から実行し直す
    restart?: boolean;
    // true の場合、まだシリーズへリンクされていない録画だけを対象にする
    onlyUnlinked?: boolean;
    // 指定した場合、直近 (id の新しい方から) この件数の録画だけを対象にする
    latest?: number;
    // 指定した場合、これらのシリーズにリンク済みの録画だけを対象にする (シリーズ単位の再解析)
    seriesIds?: SeriesId[];
}

/**
 * バックフィルの実行状態
 */
export type SeriesBackfillState = 'idle' | 'running' | 'completed' | 'canceled' | 'failed';

/**
 * ドライラン時の候補シリーズ
 */
export interface SeriesBackfillPreviewCandidate {
    // null はこのドライラン実行中に新規作成される予定のシリーズ (まだ DB に存在しない)
    seriesId: SeriesId | null;
    seriesTitle: string;
    score: number;
}

/**
 * ドライラン時の 1 録画分のプレビュー結果
 */
export interface SeriesBackfillPreviewItem {
    recordedId: RecordedId;
    title: string;
    matched: boolean;
    seriesId: SeriesId | null;
    seriesTitle: string | null;
    confidence: number | null;
    candidates: SeriesBackfillPreviewCandidate[];
}

/**
 * バックフィルの進捗状況
 */
export interface SeriesBackfillResult {
    state: SeriesBackfillState;
    dryRun: boolean;
    total: number;
    processed: number;
    linked: number;
    pending: number;
    skipped: number;
    failed: number;
    startedAt: UnixtimeMS | null;
    finishedAt: UnixtimeMS | null;
    lastRecordedId: RecordedId;
    error: string | null;
    previewItems?: SeriesBackfillPreviewItem[];
    previewTruncated?: boolean;
    // 実行時に指定された絞り込み条件 (画面での確認用)
    onlyUnlinked?: boolean;
    latest?: number | null;
    // シリーズ単位の再解析で対象にしたシリーズ数 (指定が無い場合は null)
    seriesCount?: number | null;
}

/**
 * シリーズ単位の再解析 (メタデータ再取得 + 配下の録画の判定やり直し) のオプション
 */
export interface ReanalyzeSeriesOption {
    // 対象シリーズ (1 件以上 100 件まで)
    seriesIds: SeriesId[];
    // シリーズのメタデータ (表示名・クール・総話数・外部 ID・作品コメント) も外部辞書から引き直すか (既定 true)
    refreshMetadata?: boolean;
}

/**
 * シリーズ単位の再解析の実行結果
 */
export interface ReanalyzeSeriesResult {
    // 対象にしたシリーズ数
    seriesCount: number;
    // メタデータ再取得の結果 (refreshMetadata: false の場合は null)
    metadata: RefreshSeriesMetadataResult | null;
    // 配下の録画の再判定 (バックフィル) の開始時点の状態。進捗は GET /api/series/backfill/status で追える
    backfill: SeriesBackfillResult;
}

/**
 * 放送回コメントの修復 (旧データの移し替え) の実行状態
 */
export type SeriesCommentRepairState = 'running' | 'completed' | 'canceled' | 'failed';

/**
 * 自動メタデータ修復の対象範囲 (all = 欠落のある録画すべて / series = 指定シリーズ / recorded = 指定録画)
 */
export type SeriesRepairScope = 'all' | 'series' | 'recorded';

/**
 * 自動メタデータ修復の開始オプション
 */
export interface SeriesRepairOption {
    scope?: SeriesRepairScope;
    // scope が series のとき必須
    seriesIds?: SeriesId[];
    // scope が recorded のとき必須
    recordedIds?: RecordedId[];
}

/**
 * 自動メタデータ修復の実行状態
 */
export type SeriesRepairRunState = 'idle' | 'running' | 'completed' | 'canceled' | 'failed';

/**
 * 録画ごとの修復状態
 */
export type SeriesRepairState =
    | 'pending'
    | 'running'
    | 'succeeded'
    | 'transient-failed'
    | 'no-data'
    | 'manual-locked'
    | 'excluded';

/**
 * 自動メタデータ修復の進捗・直近の実行結果・録画ごとの状態件数
 */
export interface SeriesRepairStatus {
    state: SeriesRepairRunState;
    // 直近の実行の対象範囲 (一度も実行していなければ null)
    scope: SeriesRepairScope | null;
    // 直近の実行の開始・終了時刻 (ms)
    startedAt: UnixtimeMS | null;
    finishedAt: UnixtimeMS | null;
    error: string | null;
    // 今回の実行の対象件数 (開始時に数えた件数)
    total: number;
    // 処理済み件数
    processed: number;
    // 補完が揃った件数
    succeeded: number;
    // 判定不能 (情報源に番組情報が無い・未確定のまま・再試行の上限到達) の件数
    noData: number;
    // 外部 API の一時障害で次回以降に再試行する件数
    transientFailed: number;
    // 手動確定・手動紐付けのため触らなかった件数
    manualLocked: number;
    // 録画またはシリーズが無くなっていて対象外にした件数
    excluded: number;
    // 録画中のため負荷を抑えて待った回数
    throttled: number;
    // 1 回の上限件数に達して止まったか
    limitReached: boolean;
    lastRecordedId: RecordedId;
    // 直近に完了した時刻 (ms)。未実行なら null
    lastRunAt: UnixtimeMS | null;
    // 次の定期実行予定時刻 (ms)。定期実行が無効なら null
    nextRunAt: UnixtimeMS | null;
    // 修復状態ごとの録画件数 (DB 上の全録画)
    stateCounts: { [state: string]: number };
}

/**
 * 録画品質の自動検査の対象範囲
 */
export type SeriesQualityInspectionScope = 'all' | 'series' | 'recorded';

/**
 * 録画品質の自動検査の開始オプション
 */
export interface SeriesQualityInspectionOption {
    scope?: SeriesQualityInspectionScope;
    // scope が series のとき必須
    seriesIds?: SeriesId[];
    // scope が recorded のとき必須
    recordedIds?: RecordedId[];
}

/**
 * 録画品質の自動検査の進捗・直近の実行結果・検査状態ごとの件数
 */
export interface SeriesQualityInspectionStatus {
    state: 'idle' | 'running' | 'completed' | 'canceled' | 'failed';
    // 直近の実行の対象範囲 (一度も実行していなければ null)
    scope: SeriesQualityInspectionScope | null;
    startedAt: UnixtimeMS | null;
    finishedAt: UnixtimeMS | null;
    error: string | null;
    // 今回の実行の候補件数 (開始時に数えた動画ファイル数)
    total: number;
    // 検査を試みた件数 (上限件数の対象)
    processed: number;
    // 検査が完了した件数
    inspected: number;
    // 検査済みで変化がない、または再試行期限内のため触らなかった件数
    skipped: number;
    // ffprobe のタイムアウトなど一時失敗の件数
    transientFailed: number;
    // 保存先のディレクトリが見えず再試行待ちにした件数 (削除扱いはしない)
    storageOffline: number;
    // ffprobe の失敗・ファイル欠落で解析に失敗した件数
    analysisFailed: number;
    // 検査中に録画や動画ファイルが無くなり対象外にした件数
    excluded: number;
    // 録画・エンコード・配信の負荷を避けるため待った回数
    throttled: number;
    // 1 回の上限件数に達して止まったか
    limitReached: boolean;
    lastVideoFileId: VideoFileId;
    lastRunAt: UnixtimeMS | null;
    nextRunAt: UnixtimeMS | null;
    // 検査状態ごとの動画ファイル件数 (DB 上の全件)
    stateCounts: { [state: string]: number };
}

/**
 * 放送回コメントの修復の開始オプション
 */
export interface SeriesCommentRepairOption {
    // true の場合 DB を変更せず、判定結果だけを作る (ドライラン)
    dryRun?: boolean;
    // 指定した場合、これらの作品だけを対象にする (未指定は全作品)
    seriesIds?: SeriesId[];
    // true の場合、中断した実行の続きから再開せず、先頭から新しく実行する
    restart?: boolean;
}

/**
 * 放送回コメントの修復の件数 (録画単位・話数単位・放送回単位)
 */
export interface SeriesCommentRepairCounts {
    // 判定した録画の件数
    recordings: number;
    // 放送回への紐付けが変わる録画の件数 (紐付け)
    linked: number;
    // 既に同じ放送回へ紐付いていた録画の件数
    alreadyLinked: number;
    // 新しく作成する放送回の件数 (放送局 + 放送開始時刻で数える)
    broadcastsCreated: number;
    // 既存の放送回を内容ごと更新する件数
    broadcastsUpdated: number;
    // 自局の放送予定が無く、放送回を作らなかった録画の件数
    noBroadcast: number;
    // 照会に失敗して保留にした録画の件数
    pending: number;
    // 手動の話数コメントがあるため触らなかった録画の件数
    manualSkipped: number;
    // 作品・放送回が食い違うため触らなかった録画の件数
    mismatched: number;
    // 話数コメントを放送回由来と確定して空にした話数の件数 (話数コメント移行)
    episodesMigrated: number;
    // 放送回コメントと一致せず、話数共通のまま残した話数の件数 (残置)
    episodesKept: number;
    // 照会失敗の録画があるため判定を先送りした話数の件数 (保留)
    episodesDeferred: number;
    // 手動の話数コメントのため触らなかった話数の件数 (手動スキップ)
    episodesManualSkipped: number;
}

/**
 * ロールバックの結果
 */
export interface SeriesCommentRepairRollbackResult {
    // 変更前の値へ戻した件数
    restored: number;
    // 既に変更前の状態だった件数
    alreadyRestored: number;
    // 修復で作成した放送回を削除した件数
    deletedBroadcasts: number;
    // 修復後に手で変更されているため戻さなかった項目の説明 (上限あり)
    conflicts: string[];
}

/**
 * 放送回コメントの修復の 1 回分の実行情報
 */
export interface SeriesCommentRepairRun {
    runId: string;
    state: SeriesCommentRepairState;
    // 中断・失敗した実行のうち、続きから再開できるもの
    resumable: boolean;
    // 対象の作品 (未指定は全作品)
    seriesIds: SeriesId[] | null;
    startedAt: UnixtimeMS;
    finishedAt: UnixtimeMS | null;
    // 最後に完了した作品の ID (再開はこの次の作品から)
    lastSeriesId: SeriesId;
    seriesTotal: number;
    seriesProcessed: number;
    counts: SeriesCommentRepairCounts;
    error: string | null;
    rolledBackAt: UnixtimeMS | null;
    rollback: SeriesCommentRepairRollbackResult | null;
}

/**
 * ドライランの明細 1 件 (録画の判定 または 話数コメントの移行予定)
 */
export interface SeriesCommentRepairPreviewItem {
    kind: 'recording' | 'episode';
    seriesId: SeriesId;
    recordedId: RecordedId | null;
    episodeId: number | null;
    // 録画: linked / noBroadcast / pending / manualSkipped / mismatched、話数: migrate / keep / deferred / manualSkipped
    outcome: string;
    detail: string;
    // 自局の放送予定のコメント (表示用、200 文字で切り詰め)
    programComment: string | null;
}

/**
 * ドライランの結果 (メモリ上に保持し、再起動すると消える)
 */
export interface SeriesCommentRepairDryRun {
    state: SeriesCommentRepairState;
    seriesIds: SeriesId[] | null;
    seriesTotal: number;
    seriesProcessed: number;
    startedAt: UnixtimeMS;
    finishedAt: UnixtimeMS | null;
    counts: SeriesCommentRepairCounts;
    items: SeriesCommentRepairPreviewItem[];
    // 明細が上限を超えて省略された場合 true (件数は全件を数えている)
    itemsTruncated: boolean;
    error: string | null;
}

/**
 * 放送回コメントの修復の状態 (進捗・最新の実行・履歴)
 */
export interface SeriesCommentRepairStatus {
    // 修復 (または ドライラン) が実行中か
    running: boolean;
    // 最新の実行 (無ければ null)
    run: SeriesCommentRepairRun | null;
    // 実行履歴 (新しい順)
    runs: SeriesCommentRepairRun[];
    // 続きから再開できる実行の ID (無ければ null)
    resumableRunId: string | null;
    // 最新のドライラン結果 (無ければ null)
    dryRun: SeriesCommentRepairDryRun | null;
}

/**
 * シリーズ判定 1 ステップ分のトレース (どの照会に何を投げて何が返ったか)
 */
export interface SeriesAnalyzeStep {
    // 判定ステップの識別子 (parse / programLookup / alias / workDictionary / llm / titleScoring / result など)
    step: string;
    // 画面表示用のステップ名
    label: string;
    // このステップへの入力の要約
    input: string;
    // このステップの戻り値の要約
    output: string;
    // このステップで確定したか
    matched: boolean;
    // 生の戻り値 (JSON 文字列)。デバッグ用
    detail?: string;
}

/**
 * 録画 1 件のシリーズ判定結果 (トレース付き)
 */
export interface SeriesAnalyzeResult {
    recordedId: RecordedId;
    title: string;
    channelId: ChannelId;
    startAt: UnixtimeMS;
    // シリーズへリンクされたか
    linked: boolean;
    // 未確定キューへ積まれたか
    pending: boolean;
    seriesId: SeriesId | null;
    seriesTitle: string | null;
    episodeNumber: number | null;
    episodeTitle: string | null;
    airType: string | null;
    matchMethod: string | null;
    confidence: number | null;
    // 手動確定済みで判定をスキップした場合 true
    manualLock: boolean;
    steps: SeriesAnalyzeStep[];
}

export interface MetadataProviderInfo {
    name: string;
}

export interface MetadataProviders {
    providers: MetadataProviderInfo[];
}

export interface MetadataSearchResult {
    provider: string;
    externalId: string;
    title: string;
    originalTitle?: string;
    year?: number;
    score: number;
    imageUrl?: string;
    syobocalTid?: number;
}

export interface MetadataSearchResults {
    results: MetadataSearchResult[];
}

export interface ProgramSeriesMetrics {
    unmatchedRate: number;
    confidenceHistogram: number[];
    totalPrograms: number;
    matchedPrograms: number;
    updatedAt: UnixtimeMS | null;
}
export interface AnnictWatchSyncResult {
    queued: number;
}
export interface MissingEpisodeProposalCandidate {
    programId: ProgramId;
    channelId: ChannelId;
    name: string;
    startAt: UnixtimeMS;
    endAt: UnixtimeMS;
}
export interface MissingEpisodeProposal {
    seasonNumber: number;
    episodeNumber: number;
    candidates: MissingEpisodeProposalCandidate[];
}
export interface MissingEpisodeProposals {
    proposals: MissingEpisodeProposal[];
}

/**
 * 話数の収集状態 (シリーズ詳細のヒートマップ)
 * - saved: 正常な録画がある
 * - alternative: 品質異常の録画と、正常な別放送回の録画の両方がある (正常側が最良候補)
 * - quality-issue: 録画はあるが最良候補でも drop / scramble / 欠落がある
 * - missing: 放送済みと判定できるが録画が無い
 * - not-aired: まだ放送されていないと判定できる (放送予定の未来分のみ)
 * - unknown: 放送済みかどうか判定できない、または話数が不明
 */
export type SeriesCollectionState = 'saved' | 'alternative' | 'quality-issue' | 'missing' | 'not-aired' | 'unknown';
/** 品質異常の話数に対する将来の再放送予定 (提案のみ。予約・取り込み・元録画の削除は行わない) */
export interface SeriesCollectionReplacement {
    programId: ProgramId;
    channelId: ChannelId;
    name: string;
    startAt: UnixtimeMS;
    endAt: UnixtimeMS;
}
export interface SeriesCollectionEpisode {
    /** 話数の所属シーズン。話数が不明な枠は null */
    seasonNumber: number | null;
    /** 話数番号。話数が不明な枠は null */
    episodeNumber: number | null;
    /** 話数 ID (シリーズ詳細の話数一覧と結び付ける)。録画もエピソードも無い枠は null */
    episodeId: number | null;
    state: SeriesCollectionState;
    /** この話数に紐づく録画の件数 (録画ファイル数ではない) */
    recordedCount: number;
    /** そのうち保存先が実在し再生候補にできる録画の件数 */
    playableCount: number;
    /** 最良候補の録画 ID。再生候補が無い枠は null */
    bestRecordedId: number | null;
    /** シリーズ詳細の話数一覧 (GET /api/series/{seriesId}/episodes) での位置。その一覧に出ない枠は null */
    listIndex: number | null;
    /** 状態の理由 (画面の説明文に使う) */
    reasons: string[];
    /** 品質異常の話数に対する再放送候補。他の状態では空 */
    replacements: SeriesCollectionReplacement[];
}
export interface SeriesCollectionSummary {
    /** 正常な録画がある話数 (saved + alternative) */
    normalEpisodes: number;
    /** 欠番 (放送済みで録画が無い話数) */
    missingEpisodes: number;
    /** 録画はあるが品質異常の話数 */
    qualityIssueEpisodes: number;
    notAiredEpisodes: number;
    /** 判定できない話数と、話数が不明な録画の枠 */
    unknownEpisodes: number;
    /** 話数として判定した枠の数 (話数が不明な枠を除く) */
    episodeCount: number;
    /** シリーズに紐づく録画の件数 */
    recordedCount: number;
    /** 同じ話数に録画が 2 件以上ある話数の数 (SeriesContinuity の重複と同じ数え方) */
    duplicateEpisodeCount: number;
    counts: Record<SeriesCollectionState, number>;
}
export interface SeriesCollection {
    seriesId: number;
    title: string;
    /** 再放送候補の検索に失敗した場合のみ true */
    replacementSearchFailed?: boolean;
    /** 放送予定総話数。不明なら null (不明な場合は欠番を判定せず、既知の録画の範囲内だけを扱う) */
    totalEpisodes: number | null;
    /** 話数の枠が多すぎるため episodes を切り詰めたとき true (summary は切り詰め前の全体) */
    truncated: boolean;
    summary: SeriesCollectionSummary;
    episodes: SeriesCollectionEpisode[];
}

// システム設定 (トップレベルキーごとの値。詳細な形は src/model/api/config/AppSettingSchema.ts が正)
export type AppSettingValue = Record<string, any>;

export interface AppSettingUpdateResult {
    settings: AppSettingValue;
    requiresRestart: boolean;
    requiresRestartKeys: string[];
}

export interface AppSettingHistoryItem {
    id: number;
    key: string;
    updatedAt: UnixtimeMS;
}

export interface NotificationTestResult {
    delivered: string[];
    failed: string[];
}

export interface AnnictConnectionTestResult {
    ok: boolean;
    username?: string;
    message?: string;
}

export interface SyobocalChannelMapEntry {
    chId: number;
    networkId: NetworkId;
    serviceId: ServiceId;
    syobocal?: boolean;
}

export interface SharedDataSyncResult {
    updated: boolean;
}

export interface SyobocalTitleDictionaryStatus {
    titleCount: number;
    lastUpdate: string | null;
    lastSyncedAt: number | null;
    running: boolean;
    error: string | null;
}

export interface SyobocalTitleSyncResult extends SyobocalTitleDictionaryStatus {
    imported: number;
    full: boolean;
}

export interface AnnictWorkDictionaryStatus {
    workCount: number;
    linkedToSyobocalCount: number;
    lastSyncedAt: number | null;
    running: boolean;
    error: string | null;
}

export interface AnnictWorkSyncResult extends AnnictWorkDictionaryStatus {
    imported: number;
}

export interface NotificationFailureHistoryItem {
    id: number;
    targetName: string;
    eventType: string;
    attempts: number;
    lastError: string | null;
    updatedAt: UnixtimeMS;
}

/**
 * 公開されているリリース 1 件分
 */
export interface UpdateReleaseInfo {
    // リリースタグ (例: 2.14.0-stuayu-260727)
    tag: string;
    name: string;
    // GitHub の prerelease フラグ (rc / beta / alpha 等)
    prerelease: boolean;
    publishedAt: UnixtimeMS | null;
    htmlUrl: string;
    // リリースノート (先頭のみ。UI で折りたたんで表示する)
    body: string;
}

/**
 * 更新チャンネル ('stable': 正式リリース / 'prerelease': プレリリース・ベータ)
 */
export type UpdateChannel = 'stable' | 'prerelease';

/**
 * EPGStation の導入形態 ('git': リポジトリを clone したもの / 'archive': 配布アーカイブ)
 */
export type UpdateInstallationType = 'git' | 'archive';

/**
 * EPGStation を監視・自動再起動している仕組み
 */
export type UpdateSupervisorType = 'docker' | 'systemd' | 'pm2' | 'windows-service' | 'none';

/**
 * 更新ジョブの状態
 */
export type UpdateJobStatus = 'idle' | 'running' | 'succeeded' | 'failed' | 'restarting';

/**
 * 更新ジョブの 1 行分のログ
 */
export interface UpdateJobLogLine {
    at: UnixtimeMS;
    // 'info' | 'command' | 'error'
    level: 'info' | 'command' | 'error';
    message: string;
}

/**
 * 更新ジョブ
 */
export interface UpdateJob {
    status: UpdateJobStatus;
    // 更新先のタグ (実行中・完了時のみ)
    tag: string | null;
    // 実行中のステップ名 (例: 'git fetch')
    step: string | null;
    startedAt: UnixtimeMS | null;
    finishedAt: UnixtimeMS | null;
    error: string | null;
    logs: UpdateJobLogLine[];
}

/**
 * 追従先ブランチ (main 等) の最新コミット
 */
export interface UpdateBranchInfo {
    // ブランチ名
    name: string;
    sha: string;
    shortSha: string;
    // コミットメッセージの 1 行目
    message: string;
    committedAt: UnixtimeMS | null;
    htmlUrl: string;
    // ローカルの HEAD がこのコミットと同じか
    upToDate: boolean;
}

/**
 * 更新状況
 */
export interface UpdateStatus {
    // 現在のバージョン (git 管理下ならチェックアウト中のタグ、無ければ package.json の version)
    currentVersion: string;
    // 現在のバージョンがプレリリースか
    currentIsPrerelease: boolean;
    // 最新の正式リリース / プレリリース (取得できなければ null)
    latestStable: UpdateReleaseInfo | null;
    latestPrerelease: UpdateReleaseInfo | null;
    // 通知対象となる更新 (設定で決まるチャンネルを考慮した結果。無ければ null)
    availableRelease: UpdateReleaseInfo | null;
    // availableRelease のチャンネル
    availableChannel: UpdateChannel | null;
    // 最後にリリース情報を取得できた時刻
    checkedAt: UnixtimeMS | null;
    // リリース情報の取得に失敗した場合の理由
    checkError: string | null;
    // 追従先ブランチの最新コミット (取得できなければ null)
    branch: UpdateBranchInfo | null;
    // ローカルの HEAD コミット (git 管理下のときのみ)
    currentCommit: string | null;
    // 導入形態と再起動方法
    installationType: UpdateInstallationType;
    supervisor: UpdateSupervisorType;
    // ワンクリック更新を実行できるか
    canUpdate: boolean;
    // canUpdate が false のときの理由 / true のときの再起動方法の説明
    updateNote: string;
    // 更新を伴わない再起動の挙動の説明
    restartNote: string;
    // 録画中または再接続中の録画セッション数 (取得失敗時は null)
    activeRecordingCount: number | null;
    // リリース一覧ページ
    releasesUrl: string;
    job: UpdateJob;
}

/**
 * 更新実行のリクエストボディ
 */
export interface RunUpdateOption {
    // 更新先のタグ。省略時は availableRelease のタグ
    tag?: string;
    // 更新先の指定方法。'branch' の場合はブランチの最新コミットへ追従する (既定 'tag')
    refType?: 'tag' | 'branch';
    // refType が 'branch' のときの対象ブランチ。省略時は設定のブランチ (既定 main)
    ref?: string;
    // 更新完了後に再起動するか (既定 true)
    restart?: boolean;
}

/**
 * 再起動の受付結果
 */
export interface UpdateRestartResult {
    // 再起動を担う仕組み
    supervisor: UpdateSupervisorType;
    // 再起動の挙動の説明
    note: string;
    // プロセスを終了する予定時刻
    restartAt: UnixtimeMS;
}

/**
 * ログインユーザー
 */
export interface AuthUserItem {
    id: number;
    name: string;
    // 'admin': システム管理者 (設定変更・ユーザー管理が可能) / 'user': 一般
    role: AuthRole;
    // パスワードでログインできるか (SSO のみのユーザーは false)
    hasPassword: boolean;
    // 紐付いている外部 ID プロバイダ ('google' / 'github')
    providers: string[];
    createdAt: UnixtimeMS;
}

/**
 * ログインユーザーの権限
 */
export type AuthRole = 'admin' | 'user';

/**
 * 利用できる外部 ID プロバイダ (認証状態と一緒に返す。秘密情報は含まない)
 */
export interface AuthProviderItem {
    id: string;
    label: string;
    // 認可エンドポイントへ飛ばす URL
    authorizeUrl: string;
}

/**
 * 認証状態
 */
export interface AuthStatus {
    // config.yml の auth.enabled
    enabled: boolean;
    // 初期ユーザーが作成済みか (false の場合は初期セットアップが必要)
    initialized: boolean;
    // ログイン中のユーザー (未ログインなら null)
    user: { id: number; name: string; role: AuthRole } | null;
    // 設定済みの外部 ID プロバイダ (ログイン画面のボ��ン用)
    providers: AuthProviderItem[];
    // 2 人目以降のサインアップを許可しているか
    allowSignUp: boolean;
    // 未ログインでも一般ユーザーと同じ操作を許可しているか
    allowAnonymous: boolean;
    downloadShareEnabled?: boolean;
}

/**
 * ログイン / 初期セットアップのリクエストボディ
 */
export interface AuthCredentialOption {
    name: string;
    password: string;
}

/**
 * パスワード変更のリクエストボディ
 */
export interface UpdateUserRoleOption {
    role: AuthRole;
}

/**
 * パスワード変更のリクエストボディ
 */
export interface ChangePasswordOption {
    newPassword: string;
    // 自分のパスワードを変更する場合に必要
    currentPassword?: string;
}

/**
 * config.yml の 1 入力欄の定義 (単純なキーは 1 つ、オブジェクト型のキーは複数持つ)
 */
export interface ConfigSchemaFieldInfo {
    // config 内のパス ('a.b' 形式)
    path: string;
    label: string;
    type: 'string' | 'number' | 'boolean' | 'select' | 'lines';
    minimum?: number;
    maximum?: number;
    // type が 'lines' のときの要素の型
    itemType?: 'string' | 'number';
    // type が 'select' のときの選択肢
    items?: { title: string; value: string | number }[];
    hint?: string;
    // パスワード欄など、画面・API 応答でマスクすべき項目か
    secret?: boolean;
}

/**
 * config.yml の編集可能なキーの定義
 */
export interface ConfigFieldInfo {
    key: string;
    label: string;
    hint?: string;
    // 変更に EPGStation の再起動が必要か
    requiresRestart: boolean;
    // 'gui'= 画面 (DB オーバーレイ) から編集可能 / 'ymlOnly'= config.yml でのみ設定可能
    editable: 'gui' | 'ymlOnly';
    // editable が 'ymlOnly' のときの、画面から変更できない理由 (利用者向けの日本語説明)
    reason?: string;
    // editable が 'ymlOnly' のときの理由の性質。'safety'= 恒久的な安全上の制約 (将来も GUI 化しない) /
    // 'notImplemented'= 単に GUI 側の実装が追いついていないだけ (将来 GUI 化しうる)
    reasonCategory?: 'safety' | 'notImplemented';
    // editable が 'gui' のときの入力欄一覧
    fields?: ConfigSchemaFieldInfo[];
    // editable が 'gui' かつ fields が空のとき、専用の Vue コンポーネントで編集することを示す
    // (recorded / encode / stream 等)。これが無いのに fields が空な gui 項目は
    // 「GUI 編集可能だが対応する編集 UI が未実装」を意味し、画面上に注意喚起として列挙される
    customEditor?: boolean;
}

/**
 * config.yml 編集画面用の情報
 */
// 項目 (ConfigFieldInfo.key または ConfigSchemaFieldInfo.path) ごとの出所判定結果
export type ConfigProvenance = 'default' | 'file' | 'overlay';

export interface EditableConfig {
    // 既定値 + config.yml + GUI の差分を重ねた実効値 (秘密情報はマスク済み)
    effective: { [key: string]: any };
    // config.yml をそのまま読んだ値 (既定値補完後。「ファイルの値に戻す」の表示に使う)
    file: { [key: string]: any };
    // GUI で保存されている差分
    overlay: { [key: string]: any };
    // 各項目がどこで決まっているか (既定値 / config.yml / GUI の差分) をサーバー側で判定した結果
    provenance: { [path: string]: ConfigProvenance };
    // 編集できるキーと再起動要否・出自の判定に使うメタ情報
    fields: ConfigFieldInfo[];
}

// ------------------------------------------------------------------
// SNS 投稿 (Bluesky / Misskey)
// ------------------------------------------------------------------

export type SnsAccountId = number;
export type SnsProvider = 'bluesky' | 'misskey';
export type SnsVisibility = 'public' | 'home' | 'followers' | 'specified';

export interface SnsAccountItem {
    id: SnsAccountId;
    provider: SnsProvider;
    // Bluesky: DID / Misskey: Misskey 側の user id
    remoteUserId: string;
    // Misskey のホスト名 (misskey.io) / Bluesky は PDS ホスト
    instanceUrl: string | null;
    handle: string;
    displayName: string;
    avatarUrl: string | null;
    // Misskey のみ使用。Bluesky は常に null
    defaultVisibility: SnsVisibility | null;
    defaultChannelId: string | null;
    defaultChannelName: string | null;
    isDefaultLocalOnly: boolean;
    // トークン / セッションが壊れていて再連携が必要か
    needsReauth: boolean;
    // 再連携が必要な理由。'encryption': credential が未暗号化 (鍵ローテーション等で復号できない)。
    // 'permission': MiAuth で発行済みのトークンの権限が現在アプリが要求する権限を満たしていない
    // (MiAuth は permission がトークン発行時に固定されるため、要求権限を増やしても既存トークンには反映されない)。
    // needsReauth が false のときは null
    needsReauthReason: 'encryption' | 'permission' | null;
    createdAt: UnixtimeMS;
    updatedAt: UnixtimeMS;
}

export interface SnsAccountItems {
    items: SnsAccountItem[];
}

export interface UpdateSnsAccountOption {
    // Misskey のみ有効な項目。Bluesky アカウントに指定しても無視される
    defaultVisibility?: SnsVisibility | null;
    defaultChannelId?: string | null;
    defaultChannelName?: string | null;
    isDefaultLocalOnly?: boolean;
}

export interface SnsBlueskyLoginOption {
    identifier: string;
    appPassword: string;
    // PDS ホスト。省略時は bsky.social
    service?: string;
}

export interface SnsMisskeyAuthOption {
    instanceUrl: string;
}

export interface SnsMisskeyAuthSession {
    sessionId: string;
    // ブラウザをこの URL へ遷移させると MiAuth の承認画面が開く
    authUrl: string;
}

export interface SnsMisskeyChannel {
    id: string;
    name: string;
}

export interface SnsMisskeyChannels {
    items: SnsMisskeyChannel[];
}

export interface SnsPostImage {
    // data URL (data:image/jpeg;base64,...)。最大 4 枚、Bluesky は 1 枚あたり 2MB 上限
    dataUrl: string;
}

export interface SnsPostMisskeyOption {
    visibility?: SnsVisibility;
    localOnly?: boolean;
    channelId?: string | null;
    cw?: string | null;
}

export interface SnsPostOption {
    accountIds: SnsAccountId[];
    text: string;
    // クライアントが位置指定込みで本文へ合成済みのハッシュタグ一覧。サーバーでは本文と合成しない (参考情報)
    hashtags?: string[];
    images?: SnsPostImage[];
    misskey?: SnsPostMisskeyOption;
}

export interface SnsPostAccountResult {
    accountId: SnsAccountId;
    provider: SnsProvider;
    isSuccess: boolean;
    // 成功時の投稿 URL (Bluesky は bsky.app のパーマリンク、Misskey はノートの URL)
    url?: string;
    // 失敗時の理由
    detail?: string;
}

export interface SnsPostResult {
    results: SnsPostAccountResult[];
}

// Misskey のタイムライン種別。Bluesky は常に本人のホームタイムラインを返すため無視される
export type SnsTimelineType = 'home' | 'social' | 'local' | 'channel';

export interface SnsTimelineImage {
    url: string;
    thumbnailUrl: string | null;
    isSensitive: boolean;
}

export interface SnsTimelineReaction {
    // Misskey: Unicode 絵文字 or ':name:'/':name@host:' 形式。Bluesky: 常に '❤' (like)
    name: string;
    count: number;
    // カスタム絵文字の画像 URL。Unicode 絵文字や Bluesky の like では null
    url: string | null;
    isMine: boolean;
    // Bluesky のみ。viewer.like の at-uri (like レコード)。Misskey では未使用
    reactionKey?: string;
}

export interface SnsTimelineAuthor {
    id: string;
    handle: string;
    displayName: string;
    avatarUrl: string | null;
}

export interface SnsTimelineNote {
    // Misskey: note id / Bluesky: at-uri
    id: string;
    // Bluesky のみ。like / repost に必要
    cid?: string;
    createdAt: UnixtimeMS;
    // 本文 (Misskey の MFM 記法・カスタム絵文字表記はそのまま残す)
    text: string;
    cw: string | null;
    author: SnsTimelineAuthor;
    images: SnsTimelineImage[];
    // Bluesky は like を 1 件として詰める
    reactions: SnsTimelineReaction[];
    renoteCount: number;
    isRenotedByMe: boolean;
    // Bluesky のみ。viewer.repost の at-uri (repost レコード)。Misskey では未使用
    repostKey?: string;
    // 元の投稿を開くための URL
    url: string | null;
}

export interface SnsTimeline {
    notes: SnsTimelineNote[];
    // 次ページ取得用。Misskey は untilId、Bluesky は API が返した cursor
    cursor: string | null;
}

export interface SnsMisskeyEmoji {
    name: string;
    url: string;
    category: string | null;
    aliases: string[];
}

export interface SnsMisskeyEmojis {
    emojis: SnsMisskeyEmoji[];
}

export interface SnsReactionOption {
    accountId: SnsAccountId;
    // Misskey: note id / Bluesky: at-uri
    noteId: string;
    // Misskey のみ有効。省略時は既定のリアクションを使う
    reaction?: string;
    // Bluesky で POST (like 作成) する場合に必須。対象投稿の cid
    cid?: string;
    // Bluesky で DELETE (like 取り消し) する場合に必須。
    // POST 成功時のレスポンス (SnsReactionResult.reactionKey) をそのまま渡す
    reactionKey?: string;
}

export interface SnsReactionResult {
    isSuccess: boolean;
    // Bluesky の POST 成功時のみ含まれる。DELETE 時に reactionKey として渡す
    reactionKey?: string;
    // 失敗時の理由
    detail?: string;
}

export interface SnsRenoteOption {
    accountId: SnsAccountId;
    // Misskey: note id / Bluesky: at-uri
    noteId: string;
    // Bluesky で必須。対象投稿の cid
    cid?: string;
}

export interface SnsRenoteResult {
    isSuccess: boolean;
    // 成功時、リノート/repost した元投稿を開く URL
    url?: string;
    // 失敗時の理由
    detail?: string;
}

export interface TunerItem {
    index: number;
    name: string;
    types: ChannelType[];
    isUsing: boolean;
}

export type TunerItems = TunerItem[];

export interface ProgramReminder {
    id: number;
    programId: ProgramId;
    channelId: ChannelId;
    name: string;
    startAt: UnixtimeMS;
    minutesBefore: number;
    userId: number | null;
    createdAt: UnixtimeMS;
}
export interface ProgramReminderItems { reminders: ProgramReminder[]; }
export interface ProgramReminderResponse { reminder: ProgramReminder | null; }
export interface AddProgramReminderOption { programId: ProgramId; minutesBefore: number; }

/** 録画品質の判定結果。数値を取得できない場合は counts を null とする。 */
export type RecordedQualityLevel = 'verified-normal' | 'assumed-normal' | 'drop-detected' | 'scramble-detected' | 'incomplete' | 'unknown';
export type RecordedQualitySeverity = 'none' | 'warning' | 'error';
/**
 * 判定理由の code。判定結果と同じ値 (level) のほかに、unknown の不足理由を表す値を持つ。
 * 不足理由: no-drop-log (ドロップログなし) / no-session (録画セッション情報なし) / inspection-pending (品質検査待ち) /
 * storage-offline (保存先オフライン) / analysis-failed (ファイル解析失敗) / insufficient-evidence (判定材料不足)
 */
export type RecordedQualityReasonCode =
    | RecordedQualityLevel
    | 'no-drop-log'
    | 'no-session'
    | 'inspection-pending'
    | 'storage-offline'
    | 'analysis-failed'
    | 'insufficient-evidence';
export interface RecordedQualityReason {
    code: RecordedQualityReasonCode;
    message: string;
}
export interface RecordedQuality {
    level: RecordedQualityLevel;
    severity: RecordedQualitySeverity;
    reasons: RecordedQualityReason[];
    counts: { error: number; drop: number; scrambling: number } | null;
}
/** 実ファイルの検査結果。inspectedRangeClean は検査範囲を見ていないなら null (false は検査範囲に異常あり) */
export interface RecordedQualityInspection {
    fileExists: boolean;
    containerParsed: boolean;
    hasVideoOrAudio: boolean;
    durationPlausible: boolean;
    inspectedRangeClean: boolean | null;
}
export interface RecordedQualityInput {
    dropLog: Pick<DropLogFile, 'errorCnt' | 'dropCnt' | 'scramblingCnt'> | null;
    /** 録画結果。録画セッションが無い録画は null (status/gapSec が null なのは「結果はあるが内容が不明」) */
    recordingResult: { status: RecordedItem['recordingStatus'] | null; gapSec: number | null } | null;
    source: 'local' | 'external' | null;
    /** ファイル検査結果。未指定・null は未検査 (ドロップログの無い録画を正常相当にする根拠の 1 つ) */
    inspection?: RecordedQualityInspection | null;
    /** 保存先が切断・削除されている。未指定は false。判定は unknown (削除扱いにはしない) */
    storageOffline?: boolean;
    /** ファイル解析 (ffprobe など) が失敗した。未指定は false */
    analysisFailed?: boolean;
}

/** 話数ごとにページングした録画候補 */
export interface SeriesEpisodesResult {
    total: number;
    offset: number;
    limit: number;
    episodes: SeriesEpisodeGroup[];
}
export interface SeriesEpisodeGroup {
    /** 話数が確定している場合の話数 ID。話数不明は null (一時キーは入れない) */
    episodeId: number | null;
    /**
     * 一覧内で一意な話数グループのキー。`e:<episodeId>` (話数確定)、`b:<broadcastId>` (話数不明で同じ放送回の録画を束ねたもの)、
     * `r:<recordedId>` (話数不明で放送回も無い録画)。画面の :key や一覧の識別に使う
     */
    episodeGroupKey: string;
    number: number | null;
    title: string | null;
    comment: string | null;
    thumbnail: string | null;
    watchStatus: 'unwatched' | 'watching' | 'watched' | null;
    broadcasts: SeriesEpisodeBroadcast[];
}
export interface SeriesEpisodeBroadcast {
    /** 放送回 ID。放送回が無い録画のグループは null */
    broadcastId: number | null;
    /**
     * 話数グループ内で一意な放送回グループのキー。`b:<broadcastId>` (放送回あり) または `r:<recordedId>` (放送回なし、録画ごと)
     */
    broadcastGroupKey: string;
    /**
     * 局名・開始時刻の出所。`confirmed` は放送回 (放送予定) 由来、`recording-only` は放送回が無く録画由来の値だけを出している。
     * recording-only の値を放送予定で確認済みとして扱わないこと
     */
    metadataStatus: 'confirmed' | 'recording-only';
    channelId: number | null;
    channelName: string | null;
    startAt: number | null;
    airType: 'first' | 'rerun' | 'delayed' | 'unknown';
    /** この放送回のサブタイトル。放送回が無い場合は話数共通のサブタイトル (作品辞書由来) */
    subTitle: string | null;
    broadcastComment: string | null;
    recordings: SeriesEpisodeRecording[];
}
export interface SeriesEpisodeRecording {
    recordedId: number;
    videoFiles: Array<{ id: number; type: string; name: string; size: number; width: number | null; height: number | null; bitRate: number | null }>;
    qualityLevel: RecordedQualityLevel;
    /** qualityLevel が unknown のときの不足理由 (RecordedQualityReason.code)。サーバが付けたときだけ入る */
    qualityReasonCodes?: RecordedQualityReasonCode[];
    source: 'local';
    reasons: string[];
}

/** 受信バックエンドの登録内容と Service のライブ用監視状態 */
export interface BackendInfo {
    id: string;
    name: string;
    kind: 'mirakurun' | 'mirakc' | 'edcb' | 'http-ts' | 'dlna-live';
    isDefault: boolean;
    priority: number;
    enabled: boolean;
    useForLive: boolean;
    useForRecording: boolean;
    channels: number[] | null;
    maxConcurrent: number | null;
    displayUrl: string;
    runtime: {
        backendId: string;
        health: 'healthy' | 'degraded' | 'down';
        breaker: { state: 'closed' | 'open' | 'half-open'; consecutiveFailures: number; openedAt: number | null };
        lastStatus: { ok: boolean; checkedAt: number; error: string | null } | null;
        lastStream: { ok: boolean; at: number; error: string | null } | null;
        activeUpstreams: number;
        lastError: string | null;
    };
}
/** DLNA sidecar とキャッシュの API */
export type DlnaStatus = import('./src/model/dlna/sync/IDlnaSyncModel').DlnaStatus;
export type DlnaDiscoverResult = import('./src/model/dlna/sync/IDlnaSyncModel').DlnaDiscoverResult;
export type DlnaSyncResult = import('./src/model/dlna/sync/IDlnaSyncModel').DlnaSyncResult;
export type DlnaPlaybackAvailability = import('./src/model/dlna/sync/IDlnaSyncModel').DlnaPlaybackAvailability;
export type DlnaPlaybackStatus = import('./src/model/dlna/sync/IDlnaSyncModel').DlnaPlaybackStatus;
export type DlnaPlaybackResourceInfo = import('./src/model/dlna/sync/IDlnaSyncModel').DlnaPlaybackResourceInfo;
export interface DlnaDevice {
    id: number; udn: string; friendlyName: string; manufacturer: string | null; modelName: string | null;
    modelNumber: string | null; firmware: string | null; location: string; profile: string;
    capabilities: Record<string, unknown>; online: boolean; lastSeenAt: number | null; lastSyncedAt: number | null;
    createdAt: number; updatedAt: number;
}
/** 機器の手動登録の結果。created が false なら UDN が同じ既存の機器を更新した */
export interface DlnaRegisterDeviceResult { device: DlnaDevice; created: boolean; }
export interface DlnaItem {
    id: number; deviceId: number; objectId: string; parentId: string; kind: 'container' | 'item'; title: string;
    upnpClass: string | null; metadata: Record<string, unknown>; protection: Record<string, unknown> | null;
    resources: unknown[]; durationSec: number | null; startAt: number | null; channelName: string | null;
    updatedAt: number; lastSeenSyncId: number; stale: boolean;
}
export interface DlnaItemPage { total: number; items: DlnaItem[]; }

// ------------------------------------------------------------------
// 転送ジョブ (レコーダーとの Move / ダビング受信。管理者限定)
// ------------------------------------------------------------------
export type TransferMode = import('./src/model/transfer/TransferTypes').TransferMode;
export type TransferState = import('./src/model/transfer/TransferTypes').TransferState;
export type TransferJob = import('./src/model/transfer/TransferTypes').TransferJobView;
export type TransferPreviewResult = import('./src/model/transfer/TransferTypes').TransferPreviewResult;
export type TransferProgressEvent = import('./src/model/transfer/TransferTypes').TransferProgressEvent;
export interface TransferEvent { id: number; jobId: number; at: number; state: TransferState; message: string | null; }
export interface TransferJobPage { total: number; items: TransferJob[]; }
export interface TransferJobDetail { job: TransferJob; events: TransferEvent[]; }
export interface TransferPreviewOption { deviceId: number; objectIds: string[]; mode: TransferMode; resourceIndex?: number | null; }
export interface TransferCreateOption extends TransferPreviewOption { acknowledgeWarnings: boolean; }
export interface TransferResolveOption { action: 'complete' | 'fail'; }
export interface TransferReceiveStartOption { interface: string; }
/** ダビング受信の状態 (受信中でなければ null)。port はサーバの transfer 設定値 */
export type TransferReceiveStatus = import('./src/model/transfer/ITransferJobManageModel').TransferReceiveStatus;
// ------------------------------------------------------------------
// DLNA / DTCP-IP 認証情報 (機器証明書・秘密鍵の登録・管理。管理者限定)
// ------------------------------------------------------------------

export type DtcpCredentialId = number;

// 一覧・作成・更新の応答。証明書・秘密鍵の値は含めない (値は reveal でだけ返す)
export interface DtcpCredentialItem {
    id: DtcpCredentialId;
    name: string;
    // 証明書の SHA-256 の先頭 16 文字
    certificateFingerprint: string;
    // 証明書の機器 ID (16 進大文字 10 桁)
    deviceId: string;
    // 有効なプロファイル (同時に 1 件だけ)
    isActive: boolean;
    // 証明書・秘密鍵が保存されているか (検証を通過したものだけが保存されるため、通常は両方 true)
    hasCertificate: boolean;
    hasPrivateKey: boolean;
    createdAt: UnixtimeMS;
    updatedAt: UnixtimeMS;
}

export interface DtcpCredentialItems {
    items: DtcpCredentialItem[];
}

export interface CreateDtcpCredentialOption {
    name: string;
    // 16 進文字列 (176 文字、空白・改行を含んでよい)
    certificate: string;
    // 16 進文字列 (40 文字、空白・改行を含んでよい)
    privateKey: string;
}

export interface UpdateDtcpCredentialOption {
    // 名前だけを変える場合は name のみ指定する
    name?: string;
    // 値を差し替える場合は certificate と privateKey を必ず両方指定する
    certificate?: string;
    privateKey?: string;
}

// reveal は認証有効時のシステム管理者のパスワード再入力が必要
export interface DtcpRevealOption {
    password: string;
}

export interface DtcpCredentialReveal {
    id: DtcpCredentialId;
    name: string;
    certificateFingerprint: string;
    deviceId: string;
    // 16 進文字列 (小文字)
    certificate: string;
    privateKey: string;
}

export interface DtcpCredentialBackupProfile {
    name: string;
    // ISecretCrypto で暗号化されたまま (別の鍵の環境では復元できない)
    certificateEnc: string;
    privateKeyEnc: string;
    certificateFingerprint: string;
    deviceId: string;
    isActive: boolean;
}

export interface DtcpCredentialBackup {
    format: 'epgstation-dtcp-credentials';
    version: 1;
    createdAt: UnixtimeMS;
    profiles: DtcpCredentialBackupProfile[];
}

export interface DtcpCredentialRestoreResult {
    // 復元したプロファイル数
    restored: number;
    // 指紋が既に登録済みのため取り込まなかったプロファイル数
    skipped: number;
    // 復元時に有効化したか (現在有効なプロファイルが無く、バックアップ内に有効なものが 1 件だけあった場合のみ true)
    activated: boolean;
}

// ------------------------------------------------------------------
// キャプチャライブラリ (キャプチャ画像の保存・検索・アルバム)
// ------------------------------------------------------------------

export type CaptureId = number;
export type CaptureSource = 'epgstation' | 'konomitv' | 'import';
export type CaptureSortKey = 'capturedAt' | 'broadcastAt' | 'playbackPosition';
export type CaptureAlbumBy = 'series' | 'program' | 'episode';

export interface CaptureItem {
    id: CaptureId;
    sha256: string;
    mimeType: 'image/jpeg' | 'image/png';
    width: number | null;
    height: number | null;
    size: number;
    /** 撮影日時 (UNIX ms) */
    capturedAt: number;
    /** 放送日時 (番組の放送開始、UNIX ms)。不明なら null */
    broadcastAt: number | null;
    networkId: number | null;
    serviceId: number | null;
    eventId: number | null;
    channelName: string | null;
    title: string | null;
    episodeTitle: string | null;
    seriesTitle: string | null;
    episodeNumber: number | null;
    recordedId: RecordedId | null;
    videoFileId: VideoFileId | null;
    /** 録画の再生位置 (秒)。ライブ撮影なら null */
    playbackPosition: number | null;
    isCaptionComposited: boolean;
    isCommentComposited: boolean;
    isSuperimposeComposited: boolean;
    captionText: string | null;
    favorite: boolean;
    tags: string[];
    source: CaptureSource;
    createdAt: number;
}

export interface CaptureListOption {
    title?: string;
    titleExact?: string;
    seriesTitle?: string;
    seriesTitleExact?: string;
    episodeNumber?: number;
    channelName?: string;
    captionText?: string;
    tag?: string;
    favorite?: boolean;
    capturedFrom?: number;
    capturedTo?: number;
    broadcastFrom?: number;
    broadcastTo?: number;
    sort?: CaptureSortKey;
    order?: 'asc' | 'desc';
    offset?: number;
    limit?: number;
}

export interface CaptureListResult {
    total: number;
    offset: number;
    limit: number;
    items: CaptureItem[];
}

export interface CaptureUpdateOption {
    favorite?: boolean;
    tags?: string[];
}

export interface CaptureAlbumItem {
    by: CaptureAlbumBy;
    label: string;
    seriesTitle: string | null;
    title: string | null;
    episodeNumber: number | null;
    count: number;
    coverCaptureId: CaptureId;
    latestCapturedAt: number;
}

export interface CaptureAlbumItems {
    items: CaptureAlbumItem[];
}

export interface CaptureRebuildResult {
    scanned: number;
    added: number;
    skipped: number;
    failed: number;
}

export interface CaptureWatchTarget {
    recordedId: RecordedId;
    videoFileId: VideoFileId | null;
    /** 位置が確定できたときだけ秒。確定できないときは null (位置を付けずに開く) */
    playbackPosition: number | null;
    matchedBy: 'capture' | 'program';
}

export interface CaptureUploadResult {
    capture: CaptureItem;
    /** false なら同じ画像が既に登録されていて、既存のものを返している */
    isNew: boolean;
}

/**
 * EDCB 連携 (読み取り専用。EDCB へは GET だけを送る)
 */

/** EDCB 連携の実効状態の応答 (GET /api/edcb/status) */
export interface EdcbStatus {
    /** edcb.url が設定されているか */
    configured: boolean;
    /** EDCB の予約を表示するか (edcb.showReserves。既定 false) */
    showReserves: boolean;
    /** EDCB の予約の取り込みを許可するか (edcb.allowImport。既定 false) */
    allowImport: boolean;
    /** EDCB の予約の操作 (追加・変更・削除) を許可するか (edcb.allowControl が false でなく (既定 true) edcb.ctrlUrl が非空) */
    allowControl: boolean;
}

/** EDCB 予約の取り込み計画状態 (planReserveImport の判定結果) */
export type EdcbReservePlanStatus = 'importable' | 'duplicate' | 'unknownChannel' | 'ended' | 'disabled';

/** EDCB 予約 1 件ぶんの取り込み計画 */
export interface EdcbReservePlanItem {
    /** EDCB 側予約 ID */
    reserveId: number;
    title: string;
    startAt: UnixtimeMS;
    endAt: UnixtimeMS;
    /** 引けた EPGStation の局 ID。引けなければ null */
    channelId: ChannelId | null;
    status: EdcbReservePlanStatus;
}

/** EDCB 予約取り込み計画の応答 */
export interface EdcbReserves {
    reserves: EdcbReservePlanItem[];
}

/** EDCB 予約取り込みオプション */
export interface EdcbReserveImportOption {
    /** 取り込む EDCB 側予約 ID。重複は 1 回だけ処理する */
    ids: number[];
}

/** EDCB 予約取り込み結果 1 件分 */
export interface EdcbReserveImportResultItem {
    /** EDCB 側予約 ID */
    reserveId: number;
    imported: boolean;
    /** 取り込み時に作られた EPGStation 側予約 ID (成功時のみ) */
    addedReserveId?: ReserveId;
    /** 失敗・スキップの理由 (計画状態・NotFound・エラーメッセージ) */
    reason?: string;
}

/** EDCB 予約取り込み結果 */
export interface EdcbReserveImportResult {
    results: EdcbReserveImportResultItem[];
}

/** EDCB 録画情報のドロップ対応づけ予定 1 件分 */
export interface EdcbDropPlanItem {
    recordedId: RecordedId;
    /** EDCB 側の番組名 */
    title: string;
    drops: number;
    scrambles: number;
    /** EDCB 側録画情報 ID */
    edcbRecInfoId: number;
    /** 対応づけに使ったファイルのベースネーム */
    fileName: string;
}

/** EDCB ドロップ対応づけ予定の応答 */
export interface EdcbDrops {
    drops: EdcbDropPlanItem[];
}

/** EDCB ドロップログ保存結果 1 件分 */
export interface EdcbDropSyncResultItem {
    recordedId: RecordedId;
    synced: boolean;
    /** 作成されたドロップログ ID (成功時のみ) */
    dropLogFileId?: DropLogFileId;
    /** スキップ・失敗の理由 (DropLogFileAlreadyExists / AlreadySyncedInThisRun / エラーメッセージ) */
    reason?: string;
}

/** EDCB ドロップログ保存結果 */
export interface EdcbDropSyncResult {
    results: EdcbDropSyncResultItem[];
}

/**
 * EDCB 予約の制御 (追加・変更・削除。edcb.allowControl が true かつ edcb.ctrlUrl 設定時のみ)
 */

/** EDCB 予約 1 件分の制御用表現 (GET /api/edcb/control/reserves) */
export interface EdcbControlReserveItem {
    /** EDCB 側予約 ID */
    reserveId: number;
    title: string;
    startAt: UnixtimeMS;
    endAt: UnixtimeMS;
    /** EDCB 側の局名 */
    stationName: string;
    /** 引けた EPGStation の局 ID (networkId/serviceId 一致)。引けなければ null */
    channelId: ChannelId | null;
    /** 同じ局・同じイベント ID で開始時刻差 5 分以内の番組 ID。無ければ null */
    programId: ProgramId | null;
    /** 予約が有効か (有効な recMode は 0〜4) */
    enabled: boolean;
    priority: number;
    /** イベントリレーの追従を行うか */
    tuijyuu: boolean;
    /** ぴったり録画を行うか */
    pittari: boolean;
    /** 録画開始マージン (秒)。既定設定に従うとき null */
    startMarginSec: number | null;
    /** 録画終了マージン (秒)。既定設定に従うとき null */
    endMarginSec: number | null;
    /** 録画モード (0 全サービス / 1 指定サービス / 2 全サービス (デコードなし) / 3 指定サービス (デコードなし) / 4 視聴)。有効・無効に関わらず元のモード */
    recMode: number;
    /** 字幕・データ放送設定。既定値はEDCB側で解決。 */
    serviceDataMode?: 'default' | 'none' | 'caption' | 'data' | 'both';
    /** 更新前の競合検知用トークン */
    revision?: string;
    /** 連続録画動作 */
    continueRec: boolean;
    /** 部分受信 (ワンセグ) も録画するか */
    partialRec: boolean;
    /** 固定しているチューナーの ID (0 は自動) */
    tunerId: number;
    /** 録画後の動作 (0 既定 / 1 スタンバイ / 2 休止 / 3 シャットダウン / 4 何もしない) */
    suspendMode: number;
    /** 録画後に再起動するか */
    reboot: boolean;
    comment: string;
    overlapMode: number;
}

/** EDCB 予約一覧 (制御用) の応答 */
export interface EdcbControlReserves {
    reserves: EdcbControlReserveItem[];
}

/** EDCB から受けた通知 1 件 (録画の開始・終了、チューナーのオープン失敗などのメッセージ) */
export interface EdcbActivityEvent {
    /** 通知の巡回カウンタ */
    count: number;
    /** 通知の種類の名前 */
    kind: string;
    time: UnixtimeMS;
    message: string;
    level: 'info' | 'warn' | 'error';
    /** 予約情報の更新など頻繁で目立たないもの (既定では隠す) */
    minor: boolean;
}

/** EDCB の起動中のチューナー (録画・EPG 取得をしている子プロセス) の状態 */
export interface EdcbActivityTuner {
    tunerId: number;
    tunerName: string | null;
    recording: boolean;
    epgCap: boolean;
    drop: number;
    scramble: number;
    signalLevel: number;
    reserveId: number | null;
    title: string | null;
    stationName: string | null;
    startAt: UnixtimeMS | null;
    endAt: UnixtimeMS | null;
}

/** EDCB の録画結果 1 件 (GET /api/edcb/control/results) */
export interface EdcbRecResultItem {
    id: number;
    title: string;
    startAt: UnixtimeMS;
    endAt: UnixtimeMS;
    stationName: string;
    /** 録画ファイル名 (フォルダは含まない) */
    fileName: string;
    drops: number;
    scrambles: number;
    /** EDCB の状態コード */
    recStatus: number;
    /** 状態の短い名前 (正常・チューナー不足・録画開始に失敗 など) */
    statusLabel: string;
    /** EDCB が付けたコメント (録画終了・チューナー不足のため失敗しました など) */
    comment: string;
    level: 'info' | 'warn' | 'error';
    protect: boolean;
}

/** 番組表の差の 1 件 (片方にしかない番組) */
export interface EdcbEpgDiffEvent {
    eventId: number;
    title: string;
    startAt: UnixtimeMS;
}

/** 局ごとの番組表の比較 */
export interface EdcbEpgDiffService {
    channelId: ChannelId;
    name: string;
    /** EDCB の番組表で範囲に始まる番組の数 */
    edcbCount: number;
    /** EPGStation の番組表で範囲に始まる番組の数 */
    epgstationCount: number;
    /** EDCB にあって EPGStation にない番組 (最大 5 件) */
    onlyEdcb: EdcbEpgDiffEvent[];
    /** EPGStation にあって EDCB にない番組 (最大 5 件) */
    onlyEpgstation: EdcbEpgDiffEvent[];
    /** onlyEdcb の総数 */
    onlyEdcbCount: number;
    /** onlyEpgstation の総数 */
    onlyEpgstationCount: number;
}

/** EDCB と EPGStation の番組表の差の検証 (GET /api/edcb/control/epg-diff) */
export interface EdcbEpgDiff {
    checkedAt: UnixtimeMS;
    /** 現在から何時間先までを比べたか */
    hours: number;
    /** 比べた局の数 (EDCB のサービスと対応づけられた局) */
    checkedChannels: number;
    /** EPGStation の局のうち、EDCB に対応するサービスがなく比べられなかった局の数 */
    skippedChannels: number;
    services: EdcbEpgDiffService[];
}

/** ルールと EDCB の自動予約のコピーの向き */
export type EdcbRuleCopyDirection = 'ruleToEdcb' | 'edcbToRule';

/** コピーの下見 (GET /api/edcb/control/rule-copy)。変換できない条件があれば ok が false で、理由を並べる */
export interface EdcbRuleCopyPreview {
    ok: boolean;
    /** 変換できない条件の理由 */
    unsupported: string[];
    /** コピー元の検索キーワード */
    keyword: string;
    /** コピー元の除外キーワード */
    notKeyword: string;
    /** 局の条件の数 (0 は全局) */
    serviceCount: number;
    /** ジャンルの条件の数 */
    genreCount: number;
    /** 時間帯の条件の数 */
    timeCount: number;
    priority: number;
    /** コピー元が有効か */
    enabled: boolean;
}

/** コピーの指定 (POST /api/edcb/control/rule-copy) */
export interface EdcbRuleCopyOption {
    direction: EdcbRuleCopyDirection;
    /** コピー元の ID (ruleToEdcb は EPGStation のルール ID、edcbToRule は EDCB の自動予約 ID) */
    id: number;
    /** コピーしたあと、コピー元を無効にする (同じ番組が両方で録画される二重録画を避ける) */
    disableSource?: boolean;
}

/** コピーの結果 */
export interface EdcbRuleCopyResult {
    /** コピーが完了した (disableSource の指定があれば、コピー元の無効化まで) */
    copied: boolean;
    /** 作ったコピー先の ID (ruleToEdcb は EDCB の自動予約 ID。EDCB が採番を返さなければ null、edcbToRule は EPGStation のルール ID) */
    createdId: number | null;
    /**
     * CopyFailed = コピー先を作れなかった (コピー元はそのまま) /
     * RolledBack = コピー元を無効にできなかったため、作ったコピー先を削除して元に戻した /
     * DuplicateRisk = 元に戻すことにも失敗し、同じ条件が両方で有効なまま残っている (手動で片方を無効にする必要がある)
     */
    failure: 'CopyFailed' | 'RolledBack' | 'DuplicateRisk' | null;
    reason?: string;
}

/** 予約の引き継ぎの指定 (POST /api/edcb/control/takeover) */
export interface EdcbTakeoverOption {
    /** toEpgstation = EDCB の予約を EPGStation へ / toEdcb = EPGStation の予約を EDCB へ */
    direction: 'toEpgstation' | 'toEdcb';
    /** 引き継ぐ元の予約 ID (toEpgstation は EDCB 側、toEdcb は EPGStation 側) */
    reserveId: number;
}

/** 予約の引き継ぎの結果 */
export interface EdcbTakeoverResult {
    /** 引き継ぎが完了した (元の予約を無効にした・取り消した) */
    takenOver: boolean;
    /** 引き継ぎ先に作られた予約 ID (EPGStation への引き継ぎは EPGStation の予約 ID、EDCB への引き継ぎは EDCB の予約 ID) */
    createdReserveId: number | null;
    /**
     * 失敗したときの状態。
     * ImportFailed / AddFailed = 引き継ぎ先を作れなかった (元の予約はそのまま) /
     * RolledBack = 元の予約を無効・取り消しできなかったため引き継ぎ先を削除して元に戻した /
     * DuplicateRisk = 元に戻すことにも失敗し、同じ番組が両方に残っている (手動で片方を消す必要がある)
     */
    failure: 'ImportFailed' | 'AddFailed' | 'RolledBack' | 'DuplicateRisk' | null;
    /** 失敗の理由 */
    reason?: string;
}

/** EDCB の自動予約の変更 (PUT /api/edcb/control/autoadds/{id})。指定した項目だけ変える */
export interface EdcbAutoAddChgOption {
    /** 自動予約を有効にするか (false は EDCB の「検索を無効にする」) */
    enabled?: boolean;
    /** 優先度 (1〜5) */
    priority?: number;
    /** 検索キーワード (空にもできる。ジャンルか局の条件が必要) */
    keyword?: string;
    /** 除外キーワード */
    notKeyword?: string;
    /** メモ (EDCB では除外キーワードの先頭の :note: に入る) */
    note?: string;
    /** 正規表現で検索する (キーワードと除外キーワードの両方に適用される) */
    regExp?: boolean;
    /** 番組名だけを検索する (false は概要・詳細も検索) */
    titleOnly?: boolean;
    /** 大文字小文字を区別する */
    caseSensitive?: boolean;
    /** あいまい検索 */
    aimai?: boolean;
    /** 放送局の条件 (EPGStation の局 ID。空配列は全局) */
    channelIds?: ChannelId[];
    /** ジャンルの条件 (空配列は指定なし) */
    genres?: Genre[];
}

/** 自動予約の条件で選ばれる番組の確認 (POST /api/edcb/control/autoadd-preview)。id の自動予約に、指定した編集を重ねた条件で EDCB の番組検索を行う */
export interface EdcbAutoAddPreviewOption extends EdcbAutoAddChgOption {
    /** 条件の元にする EDCB の自動予約 ID */
    id: number;
}

/** 選ばれる番組 1 件 */
export interface EdcbAutoAddMatchItem {
    eventId: number;
    title: string;
    startAt: UnixtimeMS;
    endAt: UnixtimeMS;
    /** EDCB 側の局名 */
    stationName: string;
    /** 引けた EPGStation の局 ID。引けなければ null */
    channelId: ChannelId | null;
}

/** 自動予約の条件で選ばれる番組 (これから放送される番組。開始が早い順) */
export interface EdcbAutoAddMatches {
    /** 該当する番組の総数 */
    total: number;
    /** 先頭の最大 50 件 */
    items: EdcbAutoAddMatchItem[];
}

/** EDCB の録画結果の変更 (PUT /api/edcb/control/results/{id}) */
export interface EdcbRecResultChgOption {
    /** 保護するか (保護すると EDCB は削除を受け付けない) */
    protect: boolean;
}

/** EDCB の録画結果の一覧 (新しい順) */
export interface EdcbRecResults {
    /** 絞り込み後の件数 */
    total: number;
    /** 全件のうち失敗 (error) の件数 */
    errorCount: number;
    /** 全件のうち注意 (warn) の件数 */
    warnCount: number;
    /** 絞り込み前の全件数 */
    allCount: number;
    results: EdcbRecResultItem[];
}

/** EDCB の録画結果 1 件の詳細。ドロップログ (errInfo) と番組情報を含む */
export interface EdcbRecResultDetail extends EdcbRecResultItem {
    /** ドロップ・スクランブルのログ (EDCB の errInfo) */
    errInfo: string;
    /** 番組情報 (EDCB の programInfo) */
    programInfo: string;
}

/** EDCB の自動予約 (EPG 自動予約) 1 件 */
export interface EdcbAutoAddItem {
    id: number;
    /** 検索キーワード */
    keyword: string;
    /** 除外キーワード */
    notKeyword: string;
    /** メモ */
    note: string;
    /** 自動予約を止めている */
    disabled: boolean;
    regExp: boolean;
    titleOnly: boolean;
    caseSensitive: boolean;
    aimai: boolean;
    /** 放送局の条件の数 (0 は全局) */
    serviceCount: number;
    /** ジャンル条件の数 */
    contentCount: number;
    /** 曜日・時間帯の条件の数 */
    dateCount: number;
    /** この条件で予約した件数 */
    addCount: number;
    priority: number;
    /** 録画モードが有効か (無効なら予約しても録画しない) */
    recEnabled: boolean;
    /** 局の条件のうち EPGStation の局に対応づけられたもの (局 ID) */
    channelIds: ChannelId[];
    /** 局の条件のうち EPGStation の局に対応づけられなかったものの数 */
    unmappedServiceCount: number;
    /** ジャンルの条件 (EPGStation のジャンルと同じ値。下位は 0xFF のとき省く) */
    genres: Genre[];
    /** ジャンルの条件を除外にする */
    notContent: boolean;
    /** 時間帯の条件 (ルールの SearchTime と同じ形)。変換できない時間帯があるときは timesComplex が true */
    times: SearchTime[];
    timesComplex: boolean;
    /** 時間帯の条件を除外にする */
    notDate: boolean;
    /** 番組の長さの条件 (秒。0 は指定なし) */
    durationMinSec: number;
    durationMaxSec: number;
}

/** EDCB の自動予約 (プログラム。曜日・時刻を指定) 1 件 */
export interface EdcbManualAddItem {
    id: number;
    title: string;
    stationName: string;
    /** 曜日 (0 = 日曜 〜 6 = 土曜) */
    daysOfWeek: number[];
    /** 開始時刻 (その日の 0 時からの秒) */
    startSec: number;
    durationSec: number;
    priority: number;
    recEnabled: boolean;
}

/** EDCB の自動予約の一覧 */
export interface EdcbAutoAdds {
    autoAdds: EdcbAutoAddItem[];
    manualAdds: EdcbManualAddItem[];
}

/** EDCB の録画結果の直近の要約 (直近 24 時間) */
export interface EdcbActivityRecent {
    /** 直近 24 時間の失敗の件数 */
    errorCount: number;
    /** 直近 24 時間の注意の件数 */
    warnCount: number;
    /** 直近 24 時間の失敗・注意のうち新しいもの (最大 5 件。新しい順) */
    items: EdcbRecResultItem[];
}

/** EDCB のチューナー 1 台の予約の時間割 */
export interface EdcbTunerTimelineTuner {
    tunerId: number;
    /** チューナー名 (BonDriver 名) */
    name: string;
    /** 割り当てられている予約の総数 (時間割の範囲外を含む) */
    reserveCount: number;
    /** いま録画・EPG 取得をしているか */
    inUse: boolean;
    /** 時間割の範囲にかかる予約 (開始が早い順) */
    reserves: EdcbTunerTimelineReserve[];
}

export interface EdcbTunerTimelineReserve {
    reserveId: number;
    title: string;
    startAt: UnixtimeMS;
    endAt: UnixtimeMS;
    stationName: string;
    enabled: boolean;
    /** 0 = 正常 / 1 = 一部のみ録画 / 2 = 録画不可 (チューナー不足) */
    overlapMode: number;
}

/** チューナー別の予約の時間割 (GET /api/edcb/control/tuners) */
export interface EdcbTunerTimeline {
    now: UnixtimeMS;
    /** 時間割の範囲 (現在から何時間先まで) */
    hours: number;
    tuners: EdcbTunerTimelineTuner[];
}

/** EDCB の動作状況 (GET /api/edcb/control/activity) */
export interface EdcbActivity {
    /** 録画結果の直近の要約。取得できなければ null */
    recent: EdcbActivityRecent | null;
    /** 更新通知を受け取れているか (false のあいだは通知が欠けている可能性がある) */
    watching: boolean;
    serverStatus: 'normal' | 'recording' | 'epgcap' | 'unknown';
    /** 新しい順 */
    events: EdcbActivityEvent[];
    tuners: EdcbActivityTuner[];
}

/** EDCB 予約追加オプション (POST /api/edcb/control/reserves) */
export interface EdcbControlReserveAddOption {
    programId: ProgramId;
    /** 優先度 (既定 2) */
    priority?: number;
    recMode?: number;
    serviceDataMode?: 'default' | 'none' | 'caption' | 'data' | 'both';
    continueRec?: boolean;
    partialRec?: boolean;
    tunerId?: number;
    /** イベントリレーの追従 (既定 true) */
    tuijyuu?: boolean;
    /** ぴったり録画 (既定 false) */
    pittari?: boolean;
    /** 録画開始マージン (秒)。終了マージンと両方指定か両方なし */
    startMarginSec?: number;
    /** 録画終了マージン (秒)。開始マージンと両方指定か両方なし */
    endMarginSec?: number;
}

/** EDCB 予約追加結果 (追加後に引いた予約 ID。見つからなければ null) */
export interface EdcbControlReserveAddResult {
    reserveId: number | null;
}

/** EDCB 予約変更オプション (PUT /api/edcb/control/reserves/{reserveId}) */
export interface EdcbControlReserveChgOption {
    /** 予約の有効/無効。現状と同じなら何も変えない */
    enabled?: boolean;
    priority?: number;
    tuijyuu?: boolean;
    pittari?: boolean;
    /** 録画開始マージン (秒)。終了マージンと両方指定か両方なし */
    startMarginSec?: number;
    /** 録画終了マージン (秒)。開始マージンと両方指定か両方なし */
    endMarginSec?: number;
    /** true ならマージンを既定設定に従う (useMarginFlag=false) */
    useDefaultMargin?: boolean;
    /** 録画モード (0 全サービス / 1 指定サービス / 2 全サービス (デコードなし) / 3 指定サービス (デコードなし) / 4 視聴)。有効・無効の状態は変えない */
    recMode?: number;
    /** 取得時の予約revision。指定時は書込前後を確認する */
    expectedRevision?: string;
    /** 字幕・データ放送の扱い。変更時はexpectedRevision必須 */
    serviceDataMode?: 'default' | 'none' | 'caption' | 'data' | 'both';
    /** 連続録画動作 (同じ番組の続きを別のファイルに続ける) */
    continueRec?: boolean;
    /** 部分受信 (ワンセグ) も録画するか */
    partialRec?: boolean;
    /** チューナーを固定する ID (0 は自動。EDCB が把握しているチューナーの ID だけ指定できる) */
    tunerId?: number;
    /** 録画後の動作 (0 既定 / 1 スタンバイ / 2 休止 / 3 シャットダウン / 4 何もしない) */
    suspendMode?: number;
    /** 録画後に再起動するか */
    reboot?: boolean;
}

/** Opaque, non-secret reference returned by the Source-specific profile registry. */
export interface DtcpSourceProfileReference {
    mode: 'shared' | 'individual';
    profileRef: string;
}
export interface DtcpSourceProfileSelection {
    deviceAuthentication: DtcpSourceProfileReference | null;
    protectedOutput: DtcpSourceProfileReference | null;
}
export interface DtcpSourceSettings {
    enabled: false;
    sourceStatus: 'unavailable';
    selection: DtcpSourceProfileSelection;
    options: { deviceAuthentication: DtcpSourceProfileReference[]; protectedOutput: DtcpSourceProfileReference[] };
    hasUnavailableSelection: boolean;
}

export interface DownloadShareIssueOptions {
    videoFileId: number;
    ttlSeconds?: number;
    maxUniqueIps?: number;
    maxRequestsPerMinute?: number;
    maxTotalRequests?: number;
    maxDownloadStarts?: number;
    maxConcurrent?: number;
    maxTransferMultiplier?: number;
    maxMbps?: number;
}
export interface DownloadShareIssued { id: string; path: string; expiresAt: number; }
export interface DownloadShareRecord {
    id: string;
    videoFileId: number;
    recordedId: number;
    createdBy: number;
    createdAt: number;
    expiresAt: number;
    revokedAt: number | null;
    revokedReason: string | null;
    limits: {
        expiresAt: number;
        ipWindowMs: number;
        maxUniqueIps: number;
        requestWindowMs: number;
        maxRequests: number;
        maxTotalRequests?: number;
        maxDownloadStarts: number;
        maxConcurrent: number;
        maxBytes: number;
        maxMbps?: number;
    };
    uniqueIps: number;
    requestsInWindow: number;
    totalRequests: number;
    ipGroups: { ip: string; lastSeenAt: number }[];
    downloadStarts: number;
    sentBytes: number;
    reservedBytes: number;
    activeTransfers: number;
}
export interface DownloadShareTransferStatus {
    sessionId: string;
    shareId: string;
    startedAt: number;
    rangeStart: number;
    rangeEnd: number;
    requestedBytes: number;
    sentBytes: number;
    bytesPerSecond: number;
    etaSeconds: number | null;
}
export interface DownloadShareTrafficStatus {
    maxTotalMbps: number;
    busyTotalMbps?: number;
    effectiveTotalMbps: number;
    loadState: 'disabled' | 'idle' | 'busy' | 'unknown';
    loadScope?: 'cluster' | 'service';
    occupiedSlots?: number; // shared across Services; includes unconfirmed reservations
    maxTotalConcurrent: number;
    transfers: DownloadShareTransferStatus[];
}
export interface DownloadShareList { stopped: boolean; shares: DownloadShareRecord[]; traffic: DownloadShareTrafficStatus; }
export interface DownloadShareActionResult { revoked: number; stopped: boolean; }

export interface DownloadShareAuditItem {
    id: number;
    occurredAt: number;
    event: string;
    shareId: string | null;
    recordedId: number | null;
    actorId: number | null;
    ipGroup: string | null;
    reason: string | null;
    status: number | null;
    bytes: number;
}
export interface DownloadShareAuditList { events: DownloadShareAuditItem[]; }
