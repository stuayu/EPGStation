import { Operation } from 'express-openapi';
import { resolveEdcbErrorStatus } from '../../../../api/edcb/EdcbApiErrors';
import IEdcbControlModel from '../../../../api/edcb/IEdcbControlModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';

const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
});

export const get: Operation = async (req, res) => {
    try {
        const model = container.get<IEdcbControlModel>('IEdcbControlModel');
        const filter = req.query.filter === 'problem' || req.query.filter === 'error' ? req.query.filter : 'all';
        const limit = typeof req.query.limit === 'undefined' ? undefined : Number(req.query.limit);
        const offset = typeof req.query.offset === 'undefined' ? undefined : Number(req.query.offset);
        api.responseJSON(res, 200, await model.getRecResults({ filter, limit, offset }));
    } catch (err: unknown) {
        const message = api.getErrorMessage(err);
        const status = resolveEdcbErrorStatus(message);
        if (status === 403 || status === 502 || status === 503) {
            api.responseError(res, { code: status, message });
        } else {
            api.responseServerError(res, message);
        }
    }
};

get.apiDoc = {
    summary: 'EDCB の録画結果の一覧を取得',
    tags: ['edcb'],
    description:
        'EDCB (CtrlCmd) の録画済み情報の一覧を新しい順に返す。状態 (正常・チューナー不足・録画開始に失敗・一部のみ録画 など)、ドロップ・スクランブル、EDCB のコメントを含み、失敗 (error)・注意 (warn) の件数も返す。ドロップログは詳細 (/results/{id}) で取る。読み取り専用。edcb.allowControl が false のときは EDCB へ一切接続せず 403 で拒否する',
    parameters: [
        { name: 'filter', in: 'query', required: false, schema: { type: 'string', enum: ['all', 'problem', 'error'] } },
        { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 500 } },
        { name: 'offset', in: 'query', required: false, schema: { type: 'integer', minimum: 0 } },
    ],
    responses: {
        200: {
            description: '録画結果の一覧',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/EdcbRecResults' } } },
        },
        403: errorResponse('edcb.allowControl が false (EDCB の操作を許可していない)'),
        502: errorResponse('EDCB との通信・応答に失敗'),
        503: errorResponse('EDCB 未設定 (edcb.ctrlUrl) または接続先が tcp:// 以外'),
        default: errorResponse('予期しないエラー'),
    },
};
