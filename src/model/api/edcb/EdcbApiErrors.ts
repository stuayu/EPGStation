import { EDCB_NOT_CONFIGURED, EDCB_PAGINATION_INCOMPLETE, EDCB_REQUEST_FAILED, EDCB_URL_INVALID } from './EdcbClient';

/** edcb.allowImport が true でないとき importReserves が拒否するときに投げるエラーメッセージ */
export const EDCB_IMPORT_NOT_ALLOWED = 'EdcbImportNotAllowed';

/** edcb.allowControl が true でないとき予約制御 API が拒否するときに投げるエラーメッセージ */
export const EDCB_CONTROL_NOT_ALLOWED = 'EdcbControlNotAllowed';
/** 予約制御の入力が不正なとき (範囲外・片側だけのマージン等) に投げるエラーメッセージの接頭辞 */
export const EDCB_CONTROL_BAD_REQUEST = 'EdcbControlBadRequest';
/** 番組・局・EDCB 側の局・番組表イベント・予約が見つからなかったときに投げるエラーメッセージの接頭辞 */
export const EDCB_CONTROL_NOT_FOUND = 'EdcbControlNotFound';
/** 同じ局・同じイベントの予約が既に存在するとき (追加の重複) に投げるエラーメッセージの接頭辞 */
export const EDCB_CONTROL_CONFLICT = 'EdcbControlConflict';

/**
 * EDCB 連携のエラーメッセージを HTTP ステータスへ振り分ける。
 * - 未設定・不正 URL: 503 (設定側の日直しの要る状態)
 * - allowImport が有効でない取り込み: 403 (設定で明示的に許可していない操作)
 * - allowControl が有効でない予約制御: 403 (設定で明示的に許可していない操作)
 * - 予約制御の入力不正: 400
 * - 予約制御の找不到: 404 / 重複: 409
 * - EDCB との通信失敗・不正応答 (XML パース失敗・ページング途中打ち切り・CtrlCmd 失敗): 502
 * - 該当しないもの: null (ハンドラは 500 にフォールバックする)
 * @param message: string api.getErrorMessage(e) の結果
 * @return number | null
 */
export const resolveEdcbErrorStatus = (message: string): number | null => {
    if (message === EDCB_NOT_CONFIGURED || message === EDCB_URL_INVALID) {
        return 503;
    }
    if (message === EDCB_IMPORT_NOT_ALLOWED) {
        return 403;
    }
    if (message === EDCB_CONTROL_NOT_ALLOWED) {
        return 403;
    }
    if (message === EDCB_CONTROL_BAD_REQUEST || message.startsWith(`${EDCB_CONTROL_BAD_REQUEST}:`)) {
        return 400;
    }
    if (message === EDCB_CONTROL_NOT_FOUND || message.startsWith(`${EDCB_CONTROL_NOT_FOUND}:`)) {
        return 404;
    }
    if (message === EDCB_CONTROL_CONFLICT || message.startsWith(`${EDCB_CONTROL_CONFLICT}:`)) {
        return 409;
    }
    if (message === EDCB_REQUEST_FAILED || message.startsWith(`${EDCB_REQUEST_FAILED}:`)) {
        return 502;
    }
    if (message === EDCB_PAGINATION_INCOMPLETE || message.startsWith('EdcbXml:')) {
        return 502;
    }

    return null;
};
