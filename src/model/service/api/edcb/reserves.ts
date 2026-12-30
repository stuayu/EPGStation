import { Operation } from 'express-openapi';
import { resolveEdcbErrorStatus } from '../../../api/edcb/EdcbApiErrors';
import IEdcbApiModel from '../../../api/edcb/IEdcbApiModel';
import container from '../../../ModelContainer';
import * as api from '../../api';

export const get: Operation = async (_req, res) => {
    try {
        const model = container.get<IEdcbApiModel>('IEdcbApiModel');
        api.responseJSON(res, 200, await model.getReserves());
    } catch (err: unknown) {
        const message = api.getErrorMessage(err);
        const status = resolveEdcbErrorStatus(message);
        if (status === 503) {
            api.responseError(res, { code: 503, message });
        } else if (status === 502) {
            api.responseError(res, { code: 502, message });
        } else {
            api.responseServerError(res, message);
        }
    }
};

get.apiDoc = {
    summary: 'EDCB の予約取り込み計画を取得',
    tags: ['edcb'],
    description:
        'EDCB の予約リスト (/api/EnumReserveInfo) を取得し、EPGStation の局・既存予約と突き合わせた取り込み計画を返す。DB は変更しない。読み取り専用で EDCB へは GET だけを送る',
    responses: {
        200: {
            description: '取り込み計画',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/EdcbReserves',
                    },
                },
            },
        },
        502: {
            description: 'EDCB との通信・応答パースに失敗',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/Error',
                    },
                },
            },
        },
        503: {
            description: 'EDCB 未設定 (edcb.url) または URL が http/https 以外',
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
