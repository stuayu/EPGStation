import { Operation } from 'express-openapi';
import * as express from 'express';
import * as apid from '../../../../../../api';
import { resolveEdcbErrorStatus } from '../../../../api/edcb/EdcbApiErrors';
import IEdcbControlModel from '../../../../api/edcb/IEdcbControlModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';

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

export const get: Operation = async (_req, res) => {
    try {
        const model = container.get<IEdcbControlModel>('IEdcbControlModel');
        api.responseJSON(res, 200, await model.getReserves());
    } catch (err: unknown) {
        respondError(res, err);
    }
};

get.apiDoc = {
    summary: 'EDCB の予約一覧を制御用形式で取得',
    tags: ['edcb'],
    description:
        'EDCB (CtrlCmd) の予約一覧を取得して返す。channelId は EPGStation の局 (networkId/serviceId 一致)、programId は同じ局・同じイベント ID で開始時刻差 5 分以内の番組があるときだけ。読み取り専用。edcb.allowControl が true でないときは EDCB へ一切接続せず 403 で拒否する',
    responses: {
        200: {
            description: '予約一覧',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/EdcbControlReserves',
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

export const post: Operation = async (req, res) => {
    try {
        const model = container.get<IEdcbControlModel>('IEdcbControlModel');
        const option = <apid.EdcbControlReserveAddOption>req.body;
        api.responseJSON(res, 201, await model.addReserve(option));
    } catch (err: unknown) {
        respondError(res, err);
    }
};

post.apiDoc = {
    summary: 'EDCB に予約を追加',
    tags: ['edcb'],
    description:
        '指定した番組を EDCB (CtrlCmd) の予約として追加する。番組は EPGStation の DB から引き、EDCB のサービス一覧と番組表 (開始の前後 5 分) と突き合わせて、同じイベント ID かつ開始時刻差 5 分以内のイベントが必須。同じ局・同じイベントの予約が既にあれば 409。追加後に同じ局・同じイベントの予約 ID を返す (見つからなければ null)。追加・変更・削除は 1 本の直列キューで実行する。edcb.allowControl が true でないときは EDCB へ一切接続せず 403 で拒否する',
    requestBody: {
        content: {
            'application/json': {
                schema: {
                    $ref: '#/components/schemas/EdcbControlReserveAddOption',
                },
            },
        },
        required: true,
    },
    responses: {
        201: {
            description: '追加した予約の ID (見つからなければ null)',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/EdcbControlReserveAddResult',
                    },
                },
            },
        },
        400: {
            description: '入力が不正 (優先度・マージンの範囲外、片側だけのマージン) または番組が終了済み',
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
            description: '番組・局・EDCB 側の局・番組表イベントが見つからない',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/Error',
                    },
                },
            },
        },
        409: {
            description: '同じ局・同じイベントの予約が既に存在する',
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
