import { Operation } from 'express-openapi';
import { resolveEdcbErrorStatus } from '../../../api/edcb/EdcbApiErrors';
import IEdcbApiModel from '../../../api/edcb/IEdcbApiModel';
import container from '../../../ModelContainer';
import * as api from '../../api';

export const get: Operation = async (_req, res) => {
    try {
        const model = container.get<IEdcbApiModel>('IEdcbApiModel');
        api.responseJSON(res, 200, await model.getDrops());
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
    summary: 'EDCB 録画情報のドロップ対応づけ予定を取得',
    tags: ['edcb'],
    description:
        'EDCB の録画情報 (/api/EnumRecInfo) を取得し、登録済み動画ファイルのファイル名 (ベースネーム) と突き合わせた対応づけ予定を返す。同じベースネームが片側に複数あるものは対象外。DB は変更しない。読み取り専用で EDCB へは GET だけを送る',
    responses: {
        200: {
            description: '対応づけ予定',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/EdcbDrops',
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
