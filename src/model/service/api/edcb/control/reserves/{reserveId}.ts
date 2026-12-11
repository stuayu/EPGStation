import { Operation } from 'express-openapi';
import * as express from 'express';
import { resolveEdcbErrorStatus } from '../../../../../api/edcb/EdcbApiErrors';
import IEdcbControlModel from '../../../../../api/edcb/IEdcbControlModel';
import container from '../../../../../ModelContainer';
import * as api from '../../../../api';

/**
 * EDCB 制御 API のエラーを HTTP ステータスへ振り分けて返す。
 * 未許可 403 / 入力不正 400 / 找不到 404 / 重複 409 / 通信失敗 502 / 未設定・不正 URL 503
 * @param res: express.Response
 * @param err: unknown
 */
const respondError = (res: express.Response, err: unknown): void => {
    const message = api.getErrorMessage(err);
    const status = resolveEdcbErrorStatus(message);
    if (status === 400 || status === 403 || status === 404 || status === 409 || status === 502 || status === 503) {
        api.responseError(res, { code: status, message });
    } else {
        api.responseServerError(res, message);
    }
};

export const put: Operation = async (req, res) => {
    try {
        const model = container.get<IEdcbControlModel>('IEdcbControlModel');
        const reserveId = api.parseRequestParamInt(req.params.reserveId, 'reserveId');
        await model.chgReserve(reserveId, req.body);
        api.responseJSON(res, 200, { code: 200 });
    } catch (err: unknown) {
        respondError(res, err);
    }
};

put.apiDoc = {
    summary: 'EDCB の予約を変更',
    tags: ['edcb'],
    description:
        '指定した EDCB 予約を変更する。取得した予約オブジェクトをそのまま使い、指定された項目だけを置き換える (他のフィールドは一切変えない)。有効な recMode は 0〜4、無効は 0→9 / 1→5 / 2→6 / 3→7 / 4→8 の対応で、逆変換で元のモードに戻る。指定された enabled が現状と同じなら recMode は変えない。useDefaultMargin: true はマージンを既定設定に従う。追加・変更・削除は 1 本の直列キューで実行する。edcb.allowControl が true でないときは EDCB へ一切接続せず 403 で拒否する',
    parameters: [
        {
            name: 'reserveId',
            in: 'path',
            required: true,
            schema: { type: 'integer', minimum: 1 },
        },
    ],
    requestBody: {
        content: {
            'application/json': {
                schema: {
                    $ref: '#/components/schemas/EdcbControlReserveChgOption',
                },
            },
        },
        required: true,
    },
    responses: {
        200: {
            description: '変更しました',
        },
        400: {
            description: '入力が不正 (優先度・マージンの範囲外、片側だけのマージン)',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/Error',
                    },
                },
            },
        },
        403: {
            description: 'edcb.allowControl が true でない (予約制御は明示的に許可していない)',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/Error',
                    },
                },
            },
        },
        404: {
            description: '指定した予約が見つからない',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/Error',
                    },
                },
            },
        },
        502: {
            description: 'EDCB との通信・応答に失敗',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/Error',
                    },
                },
            },
        },
        503: {
            description: 'EDCB 未設定 (edcb.ctrlUrl) または接続先が tcp:// 以外',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/Error',
                    },
                },
            },
        },
        default: {
            description: '予期しないエラー',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/Error',
                    },
                },
            },
        },
    },
};

export const del: Operation = async (req, res) => {
    try {
        const model = container.get<IEdcbControlModel>('IEdcbControlModel');
        const reserveId = api.parseRequestParamInt(req.params.reserveId, 'reserveId');
        await model.delReserve(reserveId);
        api.responseJSON(res, 200, { code: 200 });
    } catch (err: unknown) {
        respondError(res, err);
    }
};

del.apiDoc = {
    summary: 'EDCB の予約を削除',
    tags: ['edcb'],
    description:
        '指定した EDCB 予約を削除する。存在確認 (無ければ 404) してから削除する。追加・変更・削除は 1 本の直列キューで実行する。edcb.allowControl が true でないときは EDCB へ一切接続せず 403 で拒否する',
    parameters: [
        {
            name: 'reserveId',
            in: 'path',
            required: true,
            schema: { type: 'integer', minimum: 1 },
        },
    ],
    responses: {
        200: {
            description: '削除しました',
        },
        403: {
            description: 'edcb.allowControl が true でない (予約制御は明示的に許可していない)',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/Error',
                    },
                },
            },
        },
        404: {
            description: '指定した予約が見つからない',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/Error',
                    },
                },
            },
        },
        502: {
            description: 'EDCB との通信・応答に失敗',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/Error',
                    },
                },
            },
        },
        503: {
            description: 'EDCB 未設定 (edcb.ctrlUrl) または接続先が tcp:// 以外',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/Error',
                    },
                },
            },
        },
        default: {
            description: '予期しないエラー',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/Error',
                    },
                },
            },
        },
    },
};
