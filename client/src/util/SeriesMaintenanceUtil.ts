/**
 * シリーズの保守ジョブ (不足情報の自動修復・録画品質の自動検査) の表示用の変換をまとめる。
 * 状態・進捗・件数はすべてサーバの status をそのまま使い、ここでは見た目の文言・色・判定だけを作る
 * (ローカルで進捗を推測しない)。null / undefined の数値は 0 にせず「—」で表す。
 */

export type MaintenanceJobKind = 'repair' | 'quality';
export type MaintenanceRunState = 'idle' | 'running' | 'completed' | 'canceled' | 'failed';

/**
 * 画面が受け取るサーバの status のうち、表示に必要な共通項目
 * (修復と検査の両方の status を受けられるように、件数などは kind ごとに別に読む)
 */
export interface MaintenanceStatusInput {
    state: string | null | undefined;
    scope?: string | null;
    total?: number | null;
    processed?: number | null;
    error?: string | null;
    lastRunAt?: number | null;
    nextRunAt?: number | null;
    limitReached?: boolean | null;
}

export interface MaintenanceCountItem {
    label: string;
    value: string;
    // 件数の意味を補う短い説明 (hint + persistent-hint で出す)。説明が不要な件数は null
    hint: string | null;
}

/**
 * 他の保守ジョブの実行状態 (サーバの status から読んだもの)
 */
export interface MaintenanceBusyStates {
    backfill: string | null | undefined;
    commentRepair: boolean | null | undefined;
    repair: string | null | undefined;
    quality: string | null | undefined;
}

/**
 * 開始ボタンの有効・無効を決める入力
 */
export interface MaintenanceStartInput {
    state: string | null | undefined;
    // 開始リクエストを送信中か
    starting: boolean;
    // 他の保守ジョブが実行中か (サーバは 409 で拒否するが、押せないように先に止める)
    otherBusy: boolean;
    // 機能が無効 (404) か
    disabled: boolean;
}

const MAINTENANCE_FEATURE_KEY: Record<MaintenanceJobKind, string> = {
    repair: 'seriesRepair',
    quality: 'seriesQualityInspection',
};

namespace SeriesMaintenanceUtil {
    const STATE_TEXT: Record<string, string> = {
        idle: '未実行',
        running: '実行中',
        completed: '完了',
        canceled: 'キャンセル済み',
        failed: '失敗',
    };

    const SCOPE_TEXT: Record<string, string> = {
        all: '欠けた情報のある録画すべて',
        series: 'シリーズ指定',
        recorded: '録画指定',
    };

    /**
     * 件数を表示用の文字列にする。数値でない (null / undefined / NaN) ときは 0 と混同させず「—」
     * @param value: number | null | undefined
     * @return string
     */
    export const formatCount = (value: number | null | undefined): string => {
        if (typeof value !== 'number' || Number.isFinite(value) === false) return '—';

        return String(value);
    };

    /**
     * 進捗率 (0〜100)。total が 0 以下や数値でないときは 0 (除算しない)
     * @param processed: number | null | undefined
     * @param total: number | null | undefined
     * @return number
     */
    export const progressPercent = (processed: number | null | undefined, total: number | null | undefined): number => {
        if (typeof total !== 'number' || Number.isFinite(total) === false || total <= 0) return 0;
        if (typeof processed !== 'number' || Number.isFinite(processed) === false) return 0;

        return Math.min(100, Math.max(0, Math.round((processed / total) * 100)));
    };

    /**
     * 「処理済み / 対象」の表記。対象が不明なら「—」
     * @param processed: number | null | undefined
     * @param total: number | null | undefined
     * @return string
     */
    export const progressText = (processed: number | null | undefined, total: number | null | undefined): string => {
        return `${formatCount(processed)} / ${formatCount(total)}`;
    };

    /**
     * 状態の表示文言。未知の値はそのまま出さず「不明」
     * @param state: string | null | undefined
     * @return string
     */
    export const stateText = (state: string | null | undefined): string => {
        if (typeof state !== 'string' || state === '') return '—';

        return STATE_TEXT[state] ?? '不明';
    };

    /**
     * 状態チップの色。未知・未実行は既定色 (undefined)
     * @param state: string | null | undefined
     * @return string | undefined
     */
    export const stateColor = (state: string | null | undefined): string | undefined => {
        switch (state) {
            case 'running':
                return 'primary';
            case 'completed':
                return 'success';
            case 'canceled':
                return 'warning';
            case 'failed':
                return 'error';
            default:
                return undefined;
        }
    };

    /**
     * 対象範囲の表示文言
     * @param scope: string | null | undefined 一度も実行していなければ null
     * @return string
     */
    export const scopeText = (scope: string | null | undefined): string => {
        if (typeof scope !== 'string' || scope === '') return '—';

        return SCOPE_TEXT[scope] ?? '—';
    };

    /**
     * 処理の件数を、状態に応じて出す項目の一覧にする (修復と検査で項目が違う)
     * @param kind: MaintenanceJobKind
     * @param status: object サーバの status (修復または検査のもの)
     * @return MaintenanceCountItem[]
     */
    export const countItems = (kind: MaintenanceJobKind, status: object): MaintenanceCountItem[] => {
        const item = (label: string, value: number | null | undefined, hint: string | null = null): MaintenanceCountItem => ({
            label,
            value: formatCount(value),
            hint,
        });
        const num = (key: string): number | null | undefined => {
            const v = (status as Record<string, unknown>)[key];
            return typeof v === 'number' ? v : null;
        };

        if (kind === 'repair') {
            return [
                item('補完成功', num('succeeded')),
                item('判定不能', num('noData'), '情報源に番組情報がありません。期限後に再確認します'),
                item('一時失敗', num('transientFailed'), '外部 API の一時障害です。次回以降に再試行します'),
                item('手動ロック除外', num('manualLocked'), '手動で確定した録画は変更しません'),
                item('対象外', num('excluded'), '録画またはシリーズが無くなりました'),
                item('負荷回避で待機', num('throttled'), '録画中のため負荷を抑えて待った回数です'),
            ];
        }

        return [
            item('検査済み', num('inspected')),
            item('変化なし', num('skipped'), '検査済みで変わりがないため再検査していません'),
            item('一時失敗', num('transientFailed'), 'ffprobe のタイムアウトなどです。次回以降に再試行します'),
            item('保存先オフライン', num('storageOffline'), '保存先が見えないため削除扱いにせず、再試行待ちにしています'),
            item('解析失敗', num('analysisFailed'), 'ffprobe の失敗またはファイル欠落です'),
            item('対象外', num('excluded'), '検査中に録画または動画ファイルが無くなりました'),
            item('負荷回避で待機', num('throttled'), '録画・エンコードの負荷を避けるため待った回数です'),
        ];
    };

    /**
     * 最終実行日時の表示。未実行は「—」
     * @param lastRunAt: number | null | undefined ms
     * @param format: (ms: number) => string 日時整形 (既存の DateUtil を渡す)
     * @return string
     */
    export const lastRunText = (lastRunAt: number | null | undefined, format: (ms: number) => string): string => {
        if (typeof lastRunAt !== 'number' || Number.isFinite(lastRunAt) === false) return '—';

        return format(lastRunAt);
    };

    /**
     * 次回実行予定の表示。
     * null は定期実行が無効 (サーバの仕様)、過ぎていれば「まもなく」
     * @param nextRunAt: number | null | undefined ms
     * @param now: number 現在時刻 (ms)
     * @param format: (ms: number) => string
     * @return string
     */
    export const nextRunText = (nextRunAt: number | null | undefined, now: number, format: (ms: number) => string): string => {
        if (typeof nextRunAt !== 'number' || Number.isFinite(nextRunAt) === false) return '定期実行は無効';
        if (nextRunAt <= now) return 'まもなく';

        return format(nextRunAt);
    };

    /**
     * 開始・キャンセル API のエラーを利用者向けの文言にする。
     * 409 は他の保守ジョブ、404 は機能無効 (設定キー名を含む)、400 は対象の指定不正、403 は管理者権限
     * @param kind: MaintenanceJobKind
     * @param httpStatus: number | undefined レスポンスの HTTP ステータス
     * @return string
     */
    export const startErrorText = (kind: MaintenanceJobKind, httpStatus: number | null | undefined): string => {
        switch (httpStatus) {
            case 409:
                return '他の保守ジョブ (バックフィル・再解析・コメント修復・修復・検査) が実行中のため開始できません。終わってから再度お試しください';
            case 404:
                return `この機能は無効です (設定 ${MAINTENANCE_FEATURE_KEY[kind]} を確認してください)`;
            case 400:
                return '対象の指定が不正です';
            case 403:
                return '管理者権限が必要です';
            default:
                return '操作に失敗しました';
        }
    };

    /**
     * 他の保守ジョブが実行中か。修復と検査は互いに排他なので、自分以外の 4 種類を見る
     * @param kind: MaintenanceJobKind
     * @param busy: MaintenanceBusyStates
     * @return boolean
     */
    export const isOtherJobBusy = (kind: MaintenanceJobKind, busy: MaintenanceBusyStates): boolean => {
        if (busy.backfill === 'running' || busy.commentRepair === true) return true;
        if (kind === 'repair') return busy.quality === 'running';

        return busy.repair === 'running';
    };

    /**
     * 開始ボタンを押せるか。実行中・送信中・他ジョブ実行中・機能無効のときは押せない
     * @param input: MaintenanceStartInput
     * @return boolean true で押せる
     */
    export const canStart = (input: MaintenanceStartInput): boolean => {
        if (input.disabled === true) return false;
        if (input.starting === true || input.otherBusy === true) return false;

        return input.state !== 'running';
    };

    /**
     * キャンセルボタンを押せるか (実行中のときだけ)
     * @param state: string | null | undefined
     * @return boolean
     */
    export const canCancel = (state: string | null | undefined): boolean => state === 'running';

    /**
     * 開始の通知文 (snackbar)
     * @param kind: MaintenanceJobKind
     * @return string
     */
    export const startedMessage = (kind: MaintenanceJobKind): string => {
        const name = kind === 'repair' ? '不足情報の再取得' : '品質情報の再検査';

        return `${name}を開始しました`;
    };
}

export default SeriesMaintenanceUtil;
