import { Response } from 'express';
import * as api from '../../service/api';
import { transferErrorStatus, TRANSFER_STATES, TransferState } from '../../transfer/TransferTypes';

/**
 * 転送 API の失敗を応答へ変換する。既知のコードは対応するステータス、それ以外は内部の詳細を出さない 500
 * @param res: Response
 * @param error: unknown
 */
export const handleTransferError = (res: Response, error: unknown): void => {
    const message = error instanceof Error ? error.message : '';
    if (message.startsWith('Invalid route parameter') || message.startsWith('Route parameter is outside')) {
        api.responseError(res, { code: 400, message });

        return;
    }
    const status = transferErrorStatus(message);
    if (status === 500) {
        api.responseError(res, { code: 500, message: 'TransferOperationFailed' });

        return;
    }
    api.responseError(res, { code: status, message });
};

/**
 * 状態の絞り込み (配列または単一値) を取り出す。未知の値は無視する
 * @param value: unknown
 * @return TransferState[] | undefined
 */
export const parseStateQuery = (value: unknown): TransferState[] | undefined => {
    const raw = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
    const states = raw.filter(
        (state): state is TransferState =>
            typeof state === 'string' && (TRANSFER_STATES as readonly string[]).includes(state),
    );

    return states.length > 0 ? states : undefined;
};
