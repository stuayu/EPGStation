import type {
    DlnaItemView,
    DlnaPlaybackAvailability,
    DlnaPlaybackResourceInfo,
    DlnaPlaybackStatus,
    DlnaResourceSummary,
} from '../model/api/dlna/DlnaTypes';

/**
 * DLNA 録画の再生可否を画面に写すための純粋関数群。
 * 再生可否の判定はサーバ (GET .../playback) が正であり、ここは status を表示文言と再生ボタンの可否へ写像するだけ。
 * 移動可否 (DlnaItemUtil.getMoveBlockReason) とは別の判定で、互いに混ぜない。
 * I/O と Node API を使わない (クライアントの bundle から読まれる)。
 */

/** 表示の強さ (snackbar・アラートの色の根拠) */
export type DlnaPlaybackTone = 'success' | 'info' | 'warning' | 'error';

/** 再生可否の表示内容 */
export interface DlnaPlaybackView {
    /** サーバが返した status。想定外の値は null (再生不可として扱う) */
    status: DlnaPlaybackStatus | null;
    /** 再生ボタンを有効にしてよいか。unconfirmed も再生を試せるため true */
    canPlay: boolean;
    tone: DlnaPlaybackTone;
    /** 状態を説明する文言 */
    message: string;
    /** サーバが返した利用者向けの補足 (無ければ null)。機器 URL・トークンは含まれない前提 */
    detail: string | null;
    /** 再生候補 (移動専用の版は除外済み) */
    resources: DlnaPlaybackResourceInfo[];
}

interface PlaybackStatusRule {
    canPlay: boolean;
    tone: DlnaPlaybackTone;
    message: string;
}

/** status ごとの写像。新しい status を足すときはここと api.yml を同時に直す */
const PLAYBACK_STATUS_RULES: Record<DlnaPlaybackStatus, PlaybackStatusRule> = {
    available: { canPlay: true, tone: 'success', message: '再生できます' },
    unconfirmed: { canPlay: true, tone: 'warning', message: '再生対応未確認です。再生を試せますが、成功は保証されません' },
    'no-resource': { canPlay: false, tone: 'error', message: '再生に対応したリソースがありません' },
    'device-offline': { canPlay: false, tone: 'error', message: '機器がオフラインのため再生できません' },
    stale: { canPlay: false, tone: 'warning', message: '機器の情報が古くなっています。機器を同期してから再度お試しください' },
    'no-credentials': { canPlay: false, tone: 'error', message: '認証情報が未設定のため再生できません (DTCP-IP の復号に必要です)' },
    'sidecar-unavailable': { canPlay: false, tone: 'error', message: 'DLNA の再生機能が利用できません' },
    'not-authorized': { canPlay: false, tone: 'error', message: '認可・保護の条件を満たさないため再生できません' },
    'unsupported-protection': { canPlay: false, tone: 'error', message: '未対応の保護方式のため再生できません' },
};

/**
 * 移動専用の版か。型は false 固定だが、応答は実行時の値として確かめる (型で保証されない古いサーバへの防御)
 * @param resource: DlnaPlaybackResourceInfo
 * @return boolean
 */
const isMoveOnlyResource = (resource: DlnaPlaybackResourceInfo): boolean => (resource.isMoveOnly as unknown) === true;

const UNKNOWN_STATUS_RULE: PlaybackStatusRule = { canPlay: false, tone: 'error', message: '再生可否を判定できませんでした' };

/**
 * 再生可否の応答を表示内容へ写す。判定そのものは行わない。
 * 候補の版は移動専用を除き、順序はサーバの返した順を保つ。
 * @param response: DlnaPlaybackAvailability サーバの応答
 * @return DlnaPlaybackView
 */
export const getPlaybackAvailability = (response: DlnaPlaybackAvailability): DlnaPlaybackView => {
    const status = response.status;
    const rule: PlaybackStatusRule = Object.prototype.hasOwnProperty.call(PLAYBACK_STATUS_RULES, status)
        ? PLAYBACK_STATUS_RULES[status]
        : UNKNOWN_STATUS_RULE;
    const resources = (Array.isArray(response.resources) === true ? response.resources : []).filter(
        resource => isMoveOnlyResource(resource) === false,
    );

    return {
        status: Object.prototype.hasOwnProperty.call(PLAYBACK_STATUS_RULES, status) ? status : null,
        // 候補が無い応答で canPlay を立てない (サーバが available を返しても候補ゼロなら再生先が無い)
        canPlay: rule.canPlay === true && resources.length > 0,
        tone: rule.tone,
        message: rule.canPlay === true && resources.length === 0 ? PLAYBACK_STATUS_RULES['no-resource'].message : rule.message,
        detail: typeof response.reason === 'string' && response.reason !== '' ? response.reason : null,
        resources: resources,
    };
};

/**
 * 既定の再生リソース。原本 (isOriginal が true) を優先し、無ければ先頭。移動専用は含めない。候補が無ければ null
 * @param resources: DlnaPlaybackResourceInfo[]
 * @return DlnaPlaybackResourceInfo | null
 */
export const getDefaultPlaybackResource = (resources: DlnaPlaybackResourceInfo[]): DlnaPlaybackResourceInfo | null => {
    const candidates = resources.filter(resource => isMoveOnlyResource(resource) === false);
    const original = candidates.find(resource => resource.isOriginal === true);
    if (typeof original !== 'undefined') {
        return original;
    }

    return candidates.length > 0 ? candidates[0] : null;
};

/**
 * 再生候補を画質表示 (describeDlnaResource) へ渡せる形にする。使えない項目は null / false で埋める
 * @param resource: DlnaPlaybackResourceInfo
 * @return DlnaResourceSummary
 */
export const playbackResourceToSummary = (resource: DlnaPlaybackResourceInfo): DlnaResourceSummary => {
    return {
        index: resource.index,
        protocolInfo: '',
        isDtcp: resource.isDtcp === true,
        isOriginal: resource.isOriginal,
        isConverted: resource.isConverted === true,
        isMoveOnly: false,
        variantKind: null,
        qualityLabel: resource.label,
        durationMs: resource.durationMs,
        resolution: resource.resolution,
        videoCodec: null,
        bitrate: null,
        sizeBytes: null,
        cleartextSizeBytes: null,
    };
};

/**
 * 再生に使う配信 URL (相対)。サブディレクトリ運用でも current の origin 基準で解決されるよう ./ で始める
 * @param deviceId: number
 * @param itemId: number
 * @param resource: number 1 始まりのリソース番号
 * @return string
 */
export const buildDlnaStreamPath = (
    deviceId: number,
    itemId: number,
    resource: number,
    startMs: number | null = null,
    serviceId: number | null = null,
): string => {
    // 全サービスの録画は、再生するサービスを指定する (指定しないと、再生側が意図しないサービスを選ぶことがある)
    const service = serviceId !== null && Number.isSafeInteger(serviceId) === true && serviceId > 0 ? `&service=${serviceId}` : '';
    const base = `./api/dlna/devices/${deviceId}/items/${itemId}/stream?resource=${resource}${service}`;

    // 開始位置は DLNA の TimeSeekRange (サーバが DTCP-IP の録画だけに渡す)。HTTP の Range ではない
    return startMs !== null && Number.isSafeInteger(startMs) === true && startMs > 0 ? `${base}&startMs=${startMs}` : base;
};

/** サーバーで圧縮して再生するときの配信方式 */
export type ServerCompressionContainer = 'm2tsll' | 'hls';

/**
 * サーバーで圧縮して再生する配信の URL (相対)。画質は録画 (元 TS) と同じ配信プロファイルの id で選ぶ。
 * 開始位置は機器が時間シークを広告した版だけで、サーバーは整数秒で受ける (ss)。
 * @param deviceId: number
 * @param itemId: number
 * @param resource: number 1 始まりのリソース番号
 * @param container: ServerCompressionContainer
 * @param profileId: string 配信プロファイル id
 * @param startMs: number | null 開始位置 (ミリ秒)
 * @return string
 */
export const buildDlnaServerStreamPath = (
    deviceId: number,
    itemId: number,
    resource: number,
    container: ServerCompressionContainer,
    profileId: string,
    startMs: number | null = null,
    serviceId: number | null = null,
): string => {
    const params = new URLSearchParams({ resource: String(resource), profile: profileId });
    if (serviceId !== null && Number.isSafeInteger(serviceId) === true && serviceId > 0) params.set('service', String(serviceId));
    // ss は配信 API の必須パラメーター (録画の配信と同じ)。開始位置が無いときは 0 (先頭) を渡す
    const startSec = startMs !== null && Number.isSafeInteger(startMs) === true && startMs >= 1000 ? Math.floor(startMs / 1000) : 0;
    params.set('ss', String(startSec));

    return `./api/dlna/devices/${deviceId}/items/${itemId}/${container}?${params.toString()}`;
};

/** 圧縮に使える配信プロファイル (画面の選択肢) */
export interface ServerCompressionProfile {
    id: string;
    name: string;
}

/**
 * サーバーの設定から、外部録画を圧縮して配信するときの画質の選択肢を取り出す。
 * 入力は機器の MPEG-TS なので、元 TS の録画 (recorded.ts) と同じプロファイルのうち、指定の配信方式のものを使う。
 * @param profiles: サーバー設定の streamProfiles (recorded.ts)
 * @param container: ServerCompressionContainer
 * @return ServerCompressionProfile[]
 */
export const getServerCompressionProfiles = (
    profiles: { id: string; name: string; container: string }[] | undefined,
    container: ServerCompressionContainer,
): ServerCompressionProfile[] => {
    return (profiles ?? []).filter(profile => profile.container === container).map(profile => ({ id: profile.id, name: profile.name }));
};

/** 外部録画の既定の再生方式。'direct' は機器のデータをそのまま再生し、'<配信方式>:<プロファイル id>' はサーバーで圧縮する */
export type ExternalPlaybackDefault = string;

/** 既定の再生方式の保存値の既定 (MPEG-2 は HLS 1080p、それ以外はそのまま) */
export const DEFAULT_EXTERNAL_PLAYBACK_MPEG2 = 'hls:recorded-ts-hls-1080p-avc';
export const DEFAULT_EXTERNAL_PLAYBACK_OTHER = 'direct';

/** 既定の再生方式を、設定画面の選択肢の値にする */
export const toExternalPlaybackValue = (container: ServerCompressionContainer, profileId: string): ExternalPlaybackDefault => `${container}:${profileId}`;

/**
 * 保存された既定の再生方式を、この録画で使う方式に解決する。
 * 圧縮が指定でも、そのプロファイルがサーバーに無ければ同じ配信方式の先頭 (HLS は 1080 を含むものを優先) を使い、
 * 圧縮できるプロファイルが 1 つも無ければそのまま再生する。
 * @param value: 保存値
 * @param profiles: サーバーにある圧縮プロファイル
 * @return 使う方式
 */
export const resolveExternalPlaybackDefault = (
    value: string | undefined,
    profiles: { m2tsll: ServerCompressionProfile[]; hls: ServerCompressionProfile[] },
): { mode: 'direct' | ServerCompressionContainer; profileId: string | null } => {
    const direct = { mode: 'direct' as const, profileId: null };
    if (typeof value !== 'string' || value === 'direct') return direct;
    const separator = value.indexOf(':');
    const mode = value.slice(0, separator);
    if (separator < 0 || (mode !== 'hls' && mode !== 'm2tsll')) return direct;
    const id = value.slice(separator + 1);
    const list = profiles[mode];
    const found = list.find(profile => profile.id === id) ?? list.find(profile => /1080/.test(profile.id) === true) ?? list[0];

    return found === undefined ? direct : { mode, profileId: found.id };
};

/**
 * 開始位置を指定して再生できる版か。サーバは DTCP-IP の録画だけが時間指定を受け、機器が時間シークを広告した版に限る。
 * 長さが分からない版は範囲を確かめられないため対象外にする
 * @param resource: DlnaPlaybackResourceInfo | null
 * @return boolean
 */
export const canStartAtPosition = (resource: DlnaPlaybackResourceInfo | null): boolean => {
    return (
        resource !== null &&
        resource.isDtcp === true &&
        resource.supportsTimeSeek === true &&
        typeof resource.durationMs === 'number' &&
        Number.isSafeInteger(resource.durationMs) === true &&
        resource.durationMs > 0
    );
};

/** 開始位置の入力の検証結果 */
export type DlnaStartPositionResult = { ok: true; startMs: number } | { ok: false; message: string };

/**
 * 開始位置の入力 (秒数、mm:ss、h:mm:ss) をミリ秒にする。0 は先頭からで、長さ以上の位置は受けない。
 * @param text: string 入力
 * @param durationMs: number 録画の長さ (ミリ秒)
 * @return DlnaStartPositionResult
 */
export const parseStartPosition = (text: string, durationMs: number): DlnaStartPositionResult => {
    const invalid = { ok: false, message: '開始位置は「分:秒」「時:分:秒」または秒数で入力してください' } as const;
    const parts = text.trim().split(':');
    if (parts.length < 1 || parts.length > 3 || parts.some(part => /^[0-9]{1,6}$/.test(part) === false)) {
        return invalid;
    }
    const numbers = parts.map(Number);
    // 2 桁目以降 (分・秒) は 60 未満。先頭の桁だけは秒数・分数をそのまま許す
    if (numbers.slice(1).some(value => value >= 60) === true) {
        return invalid;
    }
    const seconds = numbers.reduce((total, value) => total * 60 + value, 0);
    const startMs = seconds * 1000;
    if (Number.isSafeInteger(startMs) === false || startMs >= durationMs) {
        return { ok: false, message: '開始位置が録画の長さを超えています' };
    }

    return { ok: true, startMs };
};

/**
 * 開始位置の表示 (h:mm:ss、1 時間未満は m:ss)
 * @param startMs: number
 * @return string
 */
export const formatStartPosition = (startMs: number): string => {
    const total = Math.floor(Math.max(0, startMs) / 1000);
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    const two = (value: number): string => String(value).padStart(2, '0');

    return hours > 0 ? `${hours}:${two(minutes)}:${two(seconds)}` : `${minutes}:${two(seconds)}`;
};

/** 外部録画の視聴画面のパス */
export const DLNA_WATCH_PATH = '/dlna/watch';

/**
 * 外部録画の視聴画面への遷移先。通常録画の識別子 (recordedId / videoFileId) は含めない
 * @param item: DlnaItemView 録画 (フォルダは渡さない)
 * @param resource: number 再生するリソース番号
 * @return { path: string; query: Record<string, string> }
 */
export const buildDlnaWatchLocation = (item: DlnaItemView, resource?: number): { path: string; query: Record<string, string> } => {
    const query: Record<string, string> = {
        deviceId: String(item.deviceId),
        itemId: String(item.id),
        title: item.title,
    };
    if (resource !== undefined) query.resource = String(resource);

    return {
        path: DLNA_WATCH_PATH,
        query,
    };
};

/**
 * 配信 URL の取得に失敗したときの利用者向けの文言。機器 URL・トークンは含めない
 * @param status: number HTTP ステータス
 * @return string
 */
export const describeDlnaStreamFailure = (status: number): string => {
    switch (status) {
        case 400:
            return '再生の指定が正しくありません';
        case 404:
            return '録画が見つかりません。機器を同期してから再度お試しください';
        case 409:
            return 'DLNA 機器または録画が利用できません (DLNA 機能が無効か、機器がオフラインです)';
        case 416:
            return '指定された範囲は再生できません';
        case 502:
            return '機器からの取得に失敗しました。機器の状態を確認してください';
        case 503:
            return '同時に再生できる数の上限に達しています。しばらくしてから再度お試しください';
        default:
            return `再生を開始できませんでした (HTTP ${status})`;
    }
};
