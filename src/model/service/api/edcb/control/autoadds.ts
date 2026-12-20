import { Operation } from 'express-openapi';
import { resolveEdcbErrorStatus } from '../../../../api/edcb/EdcbApiErrors';
import IEdcbControlModel from '../../../../api/edcb/IEdcbControlModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';

const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
});

export const get: Operation = async (_req, res) => {
    try {
        const model = container.get<IEdcbControlModel>('IEdcbControlModel');
        api.responseJSON(res, 200, await model.getAutoAdds());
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
    summary: 'EDCB の自動予約の一覧を取得',
    tags: ['edcb'],
    description:
        'EDCB (CtrlCmd) の自動予約 (EPG 自動予約と、曜日・時刻を指定する自動予約) の一覧を返す。キーワード・除外キーワード・条件の数・予約した件数・優先度を含む。読み取り専用。edcb.allowControl が false のときは EDCB へ一切接続せず 403 で拒否する',
    responses: {
        200: {
            description: '自動予約の一覧',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/EdcbAutoAdds' } } },
        },
        403: errorResponse('edcb.allowControl が false (EDCB の操作を許可していない)'),
        502: errorResponse('EDCB との通信・応答に失敗'),
        503: errorResponse('EDCB 未設定 (edcb.ctrlUrl) または接続先が tcp:// 以外'),
        default: errorResponse('予期しないエラー'),
    },
};
