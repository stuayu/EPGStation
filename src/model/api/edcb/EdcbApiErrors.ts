import { EDCB_NOT_CONFIGURED, EDCB_PAGINATION_INCOMPLETE, EDCB_REQUEST_FAILED, EDCB_URL_INVALID } from './EdcbClient';

/** edcb.allowImport が true でないとき importReserves が拒否するときに投げるエラーメッセージ */
export const EDCB_IMPORT_NOT_ALLOWED = 'EdcbImportNotAllowed';

/**
 * EDCB 連携のエラーメッセージを HTTP ステータスへ振り分ける。
 * - 未設定・不正 URL: 503 (設定側の日直しの要る状態)
 * - allowImport が有効でない取り込み: 403 (設定で明示的に許可していない操作)
 * - EDCB との通信失敗・不正応答 (XML パース失敗・ページング途中打ち切り): 502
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
    if (message === EDCB_REQUEST_FAILED || message.startsWith(`${EDCB_REQUEST_FAILED}:`)) {
        return 502;
    }
    if (message === EDCB_PAGINATION_INCOMPLETE || message.startsWith('EdcbXml:')) {
        return 502;
    }

    return null;
};
