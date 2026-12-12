import { Operation } from 'express-openapi';
import { resolveEdcbErrorStatus } from '../../../../../api/edcb/EdcbApiErrors';
import IEdcbControlModel from '../../../../../api/edcb/IEdcbControlModel';
import container from '../../../../../ModelContainer';
import * as api from '../../../../api';

const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
});

export const get: Operation = async (req, res) => {
    try {
        const model = container.get<IEdcbControlModel>('IEdcbControlModel');
        api.responseJSON(res, 200, await model.getRecResult(api.parseRequestParamInt(req.params.id, 'id')));
    } catch (err: unknown) {
        const message = api.getErrorMessage(err);
        const status = resolveEdcbErrorStatus(message);
        if (status === 400 || status === 403 || status === 404 || status === 502 || status === 503) {
            api.responseError(res, { code: status, message });
        } else {
            api.responseServerError(res, message);
        }
    }
};

get.apiDoc = {
    summary: 'EDCB の録画結果 1 件の詳細を取得',
    tags: ['edcb'],
    description:
        'EDCB (CtrlCmd) の録画済み情報を 1 件返す。録画中のドロップ・スクランブル・信号レベルのログ (errInfo) と番組情報 (programInfo) を含む。読み取り専用。edcb.allowControl が false のときは EDCB へ一切接続せず 403 で拒否する',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer', minimum: 0 } }],
    responses: {
        200: {
            description: '録画結果の詳細',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/EdcbRecResultDetail' } } },
        },
        403: errorResponse('edcb.allowControl が false (EDCB の操作を許可していない)'),
        404: errorResponse('指定した録画結果が EDCB に無い'),
        502: errorResponse('EDCB との通信・応答に失敗'),
        503: errorResponse('EDCB 未設定 (edcb.ctrlUrl) または接続先が tcp:// 以外'),
        default: errorResponse('予期しないエラー'),
    },
};
