import { Operation } from 'express-openapi';
import * as apid from '../../../../../../api';
import { resolveEdcbErrorStatus } from '../../../../api/edcb/EdcbApiErrors';
import IEdcbApiModel from '../../../../api/edcb/IEdcbApiModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';

export const post: Operation = async (req, res) => {
    try {
        const model = container.get<IEdcbApiModel>('IEdcbApiModel');
        const option = <apid.EdcbReserveImportOption>req.body;
        api.responseJSON(res, 200, await model.importReserves(option.ids));
    } catch (err: unknown) {
        const message = api.getErrorMessage(err);
        const status = resolveEdcbErrorStatus(message);
        if (status === 403) {
            api.responseError(res, { code: 403, message });
        } else if (status === 503) {
            api.responseError(res, { code: 503, message });
        } else if (status === 502) {
            api.responseError(res, { code: 502, message });
        } else {
            api.responseServerError(res, message);
        }
    }
};

post.apiDoc = {
    summary: 'EDCB の予約を取り込む',
    tags: ['edcb'],
    description:
        '指定した EDCB 予約 ID を実行時に取得し直して計画を再計算し、importable のものだけを既存の手動予約追加で登録する。eventId があり同じ局の番組が DB にあれば programId 指定、なければ時刻指定予約。EDCB のマージンが null でなければ秒を引き継ぐ。1 件の失敗で残りを止めず、ID ごとに成否と理由を返す。DB への影響は予約の追加だけ。edcb.allowImport が true でないときは何も書かずに 403 で拒否する',
    requestBody: {
        content: {
            'application/json': {
                schema: {
                    $ref: '#/components/schemas/EdcbReserveImportOption',
                },
            },
        },
        required: true,
    },
    responses: {
        200: {
            description: 'ID ごとの取り込み結果',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/EdcbReserveImportResult',
                    },
                },
            },
        },
        403: {
            description: 'edcb.allowImport が true でない (取り込みは明示的に許可していない)',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/Error',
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
