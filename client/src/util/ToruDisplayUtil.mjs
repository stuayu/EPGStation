/**
 * トル数 (KonomiTV 互換の人気度) と予約状態の表示判定。
 * 画面に依存しない純粋関数だけを置く (test/ut/client-toru-display-util.test.js で検証)。
 *
 * 予約状態は boolean にせず ReservationStatus の列挙で扱う。
 * 競合・スキップ・重複を「予約済み」として描かないこと。
 */

/** 人気度の段階 (サーバ ToruCountItem.popularityLevel と一致) */
export const TORU_POPULARITY_LEVELS = Object.freeze(['normal', 'many', 'so-many', 'festival']);

/**
 * 番組表での表示設定
 * - standard: 全番組にトル数を出す (人気度は色とアイコンで示す)
 * - popular: 人気番組 (normal より上) だけ強調する
 * - popular-unreserved: 人気かつ未予約の番組だけ強調する
 * - number: 数値だけ出す (強調無し)
 * - hidden: 出さない
 */
export const TORU_GUIDE_DISPLAY_MODES = Object.freeze(['standard', 'popular', 'popular-unreserved', 'number', 'hidden']);

/** 全国計・地域値から表示用の値を選ぶ。旧 API 応答では全国値にフォールバックする。 */
export function resolveToruDisplayValues(item, mode = 'national') {
    const local = mode === 'local';
    return {
        count: local && Number.isFinite(item?.localCount) && item.localCount >= 0 ? item.localCount : item?.count,
        highlightBase: local && item?.localHighlightBase !== undefined ? item.localHighlightBase : (item?.highlightBase ?? null),
        ratio: local && item?.localRatio !== undefined ? item.localRatio : (item?.ratio ?? null),
        popularityLevel: local && item?.localPopularityLevel != null ? item.localPopularityLevel : (item?.popularityLevel ?? null),
    };
}

/** 番組表でトル数を省略する放送時間 (分)。狭いセルは番組詳細で確認できる */
export const TORU_GUIDE_MIN_DURATION_MIN = 15;

/**
 * 予約状態の表示区分
 * - reserved: 正常に予約済み (手動・ルール・録画中・録画済み)
 * - warning: 予約はあるが録画されない可能性がある (競合・スキップ・重複)
 * - unreserved: 予約なし
 * - unknown: 状態未確認 (通信失敗を含む)。未予約として扱わない
 */
export const RESERVATION_TONES = Object.freeze(['reserved', 'warning', 'unreserved', 'unknown']);

const RESERVATION_LABELS = Object.freeze({
    unreserved: '未予約',
    manual: '予約済み (手動)',
    rule: '予約済み (ルール)',
    conflict: '予約競合',
    skipped: 'スキップ',
    duplicate: '重複',
    recording: '録画中',
    recorded: '録画済み',
    partial: '部分録画',
    failed: '録画失敗',
    unknown: '状態未確認',
});

const RESERVATION_TONE_BY_STATUS = Object.freeze({
    unreserved: 'unreserved',
    manual: 'reserved',
    rule: 'reserved',
    conflict: 'warning',
    skipped: 'warning',
    duplicate: 'warning',
    recording: 'reserved',
    recorded: 'reserved',
    partial: 'warning',
    failed: 'warning',
    unknown: 'unknown',
});

/**
 * 人気度の段階を日本語ラベルにする
 * @param {string|null|undefined} level
 * @return {string} level が無い場合は空文字
 */
export function getToruLevelLabel(level) {
    switch (level) {
        case 'normal':
            return '通常';
        case 'many':
            return '多い';
        case 'so-many':
            return 'とても多い';
        case 'festival':
            return 'お祭り';
        default:
            return '';
    }
}

/**
 * 人気度の段階に対応する CSS クラス名 (色・アイコンの切替に使う)
 * @param {string|null|undefined} level
 * @return {string}
 */
export function getToruLevelClass(level) {
    return TORU_POPULARITY_LEVELS.includes(level) ? `toru-level-${level}` : 'toru-level-none';
}

/**
 * 人気度の段階に対応する Material Design Icons 名 (色だけで区別しないためのアイコン)
 * @param {string|null|undefined} level
 * @return {string}
 */
export function getToruLevelIcon(level) {
    switch (level) {
        case 'many':
            return 'mdi-account-multiple';
        case 'so-many':
            return 'mdi-fire';
        case 'festival':
            return 'mdi-party-popper';
        case 'normal':
            return 'mdi-account-group-outline';
        default:
            return 'mdi-account-group-outline';
    }
}

/**
 * トル数を表示用の文字列にする。0 は有効な値として「0」を返す
 * @param {number} count
 * @return {string}
 */
export function formatToruCount(count) {
    return Number.isFinite(count) ? Math.trunc(count).toLocaleString('ja-JP') : '-';
}

/**
 * 番組詳細で全国計・集計局数・この局の値を表示する。旧 API 応答では詳細値が無い。
 * @param {number|null|undefined} count 全国計
 * @param {number|null|undefined} stationCount 集計局数
 * @param {number|null|undefined} localCount この局の値
 * @return {string|null}
 */
export function formatToruNationalSummary(count, stationCount, localCount) {
    if (![count, stationCount, localCount].every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0)) return null;
    return `全国 ${formatToruCount(count)} トル (${formatToruCount(stationCount)}局計)・この局 ${formatToruCount(localCount)}`;
}

/** 番組詳細で地域別・全国の両方を表示する。 */
export function formatToruCountSummary(count, stationCount, localCount, mode = 'national') {
    if (![count, localCount].every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0)) return null;
    if (mode === 'local') return `この地域 ${formatToruCount(localCount)} トル・全国 ${formatToruCount(count)} トル`;
    if (typeof stationCount !== 'number' || !Number.isFinite(stationCount) || stationCount < 0) return null;
    return formatToruNationalSummary(count, stationCount, localCount);
}

/**
 * 基準値に対する倍率を表示する。基準値が無い (ratio が null) ときは null
 * @param {number|null|undefined} ratio
 * @return {string|null}
 */
export function formatToruRatio(ratio) {
    if (typeof ratio !== 'number' || !Number.isFinite(ratio)) return null;
    return `${ratio.toFixed(1)}倍`;
}

/**
 * 放送波グループの表示名 (1: 地上デジタル / 2: BS / 5: 110度CS)
 * @param {number|null|undefined} groupId
 * @return {string}
 */
export function getToruGroupLabel(groupId) {
    switch (groupId) {
        case 1:
            return '地上デジタル';
        case 2:
            return 'BS';
        case 5:
            return '110度CS';
        default:
            return '総合';
    }
}

/**
 * トル数の値が「取得できている」かどうか。未取得 (undefined / null) と 0 トルを区別する
 * @param {object|null|undefined} item ToruCountItem
 * @return {boolean}
 */
export function isToruAvailable(item) {
    return item !== null && typeof item === 'object' && Number.isFinite(item.count) && item.count >= 0;
}

/**
 * 番組表セルにどの表示を出すかを決める
 * @param {string} mode TORU_GUIDE_DISPLAY_MODES のいずれか
 * @param {object|null|undefined} item ToruCountItem (未取得なら null)
 * @param {boolean} isReserved 正常な予約 (予約済み) かどうか
 * @return {{ visible: boolean, emphasized: boolean, showCount: boolean }}
 */
export function resolveGuideToruMode(mode, item, isReserved) {
    const hidden = { visible: false, emphasized: false, showCount: false };
    if (!isToruAvailable(item) || mode === 'hidden') return hidden;

    const isPopular = typeof item.popularityLevel === 'string' && item.popularityLevel !== 'normal';
    switch (mode) {
        case 'popular':
            return isPopular ? { visible: true, emphasized: true, showCount: true } : hidden;
        case 'popular-unreserved':
            return isPopular && isReserved !== true ? { visible: true, emphasized: true, showCount: true } : hidden;
        case 'number':
            return { visible: true, emphasized: false, showCount: true };
        case 'standard':
        default:
            return { visible: true, emphasized: isPopular, showCount: true };
    }
}

/**
 * 番組が短くてトル数を省くべきか
 * @param {number} durationMin 放送時間 (分)
 * @return {boolean}
 */
export function shouldOmitToruForCell(durationMin) {
    return !Number.isFinite(durationMin) || durationMin < TORU_GUIDE_MIN_DURATION_MIN;
}

/**
 * 番組表の予約 class (reserve / conflict / skip / overlap) を ReservationStatus に変換する
 * @param {string|undefined} type GuideReserveUtil の ReserveType
 * @param {number|undefined} ruleId ルール予約なら ruleId
 * @return {string} ReservationStatus
 */
export function summaryFromReserveType(type, ruleId) {
    switch (type) {
        case 'reserve':
            return ruleId === undefined || ruleId === null ? 'manual' : 'rule';
        case 'conflict':
            return 'conflict';
        case 'skip':
            return 'skipped';
        case 'overlap':
            return 'duplicate';
        default:
            return 'unreserved';
    }
}

/**
 * ReservationSummary を画面表示用の値にする
 * @param {{ status: string, reserveIds?: number[], recordedIds?: number[] } | 'unknown' | null | undefined} summary
 * @return {{ status: string, label: string, tone: string, isReserved: boolean, reserveCount: number }}
 */
export function toReservationView(summary) {
    if (summary === null || summary === undefined || summary === 'unknown' || typeof summary !== 'object') {
        return { status: 'unknown', label: RESERVATION_LABELS.unknown, tone: 'unknown', isReserved: false, reserveCount: 0 };
    }
    const status = typeof summary.status === 'string' && Object.prototype.hasOwnProperty.call(RESERVATION_LABELS, summary.status) ? summary.status : 'unknown';
    const reserveCount = Array.isArray(summary.reserveIds) ? summary.reserveIds.length : 0;
    return {
        status,
        label: RESERVATION_LABELS[status],
        tone: RESERVATION_TONE_BY_STATUS[status],
        // 正常予約として扱う状態 (競合・スキップ・重複は含めない)
        isReserved: status === 'manual' || status === 'rule' || status === 'recording' || status === 'recorded',
        reserveCount,
    };
}

/**
 * 予約状態が絞り込み条件 (RANKING_RESERVATION_FILTERS の値) に当たるか
 * @param {string} status ReservationStatus
 * @param {string} filter 'reserved' | 'unreserved' | 'conflict' | 'skipped' | 'duplicate'
 * @return {boolean}
 */
export function reservationStatusMatchesFilter(status, filter) {
    switch (filter) {
        case 'reserved':
            return status === 'manual' || status === 'rule' || status === 'recording' || status === 'recorded';
        case 'unreserved':
            return status === 'unreserved';
        case 'conflict':
            return status === 'conflict';
        case 'skipped':
            return status === 'skipped';
        case 'duplicate':
            return status === 'duplicate';
        default:
            return false;
    }
}

/**
 * 予約状態をダイアログ (ProgramDialog) の予約表示へ渡す形に変換する。
 * 正常予約・競合・スキップ・重複のいずれかに予約 ID があるときだけ返す。
 * 未確認・未予約・録画済みのみは undefined (予約ボタンの表示を既存どおりに保つ)
 * @param {{ status: string, reserveIds?: number[], ruleId?: number } | 'unknown' | null | undefined} summary
 * @return {{ type: string, reserveId: number, ruleId?: number } | undefined}
 */
export function toDialogReserve(summary) {
    if (summary === null || summary === undefined || summary === 'unknown' || typeof summary !== 'object') return undefined;
    if (!Array.isArray(summary.reserveIds) || summary.reserveIds.length === 0) return undefined;
    const type = DIALOG_RESERVE_TYPE_BY_STATUS[summary.status];
    if (type === undefined) return undefined;
    const result = { type, reserveId: summary.reserveIds[0] };
    if (typeof summary.ruleId === 'number') result.ruleId = summary.ruleId;
    return result;
}

const DIALOG_RESERVE_TYPE_BY_STATUS = Object.freeze({
    manual: 'reserve',
    rule: 'reserve',
    recording: 'reserve',
    conflict: 'conflict',
    skipped: 'skip',
    duplicate: 'overlap',
});

/**
 * 録画済みの「録画時点のトル数」スナップショットを取り出す。
 * 値は録画開始時に保存された値だけを返す (現在のトル数や推測値は作らない)。
 * 未取得 (toruCount が null / 数値でない) は null。
 * @param {object|null|undefined} recorded 録画済み情報 (toruCount / toruHighlightBase / toruCapturedAt)
 * @return {{ count: number, highlightBase: number|null, capturedAt: number|null } | null}
 */
export function getRecordedToruSnapshot(recorded) {
    if (recorded === null || typeof recorded !== 'object') return null;
    const count = recorded.toruCount;
    if (typeof count !== 'number' || !Number.isFinite(count) || count < 0) return null;
    const base = recorded.toruHighlightBase;
    const capturedAt = recorded.toruCapturedAt;
    return {
        count,
        highlightBase: typeof base === 'number' && Number.isFinite(base) ? base : null,
        capturedAt: typeof capturedAt === 'number' && Number.isFinite(capturedAt) ? capturedAt : null,
    };
}
