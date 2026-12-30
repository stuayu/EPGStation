import { Operation } from 'express-openapi';
import { resolveEdcbErrorStatus } from '../../../../api/edcb/EdcbApiErrors';
import IEdcbControlModel from '../../../../api/edcb/IEdcbControlModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';

const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
});

export const post: Operation = async (_req, res) => {
    try {
        const model = container.get<IEdcbControlModel>('IEdcbControlModel');
        await model.epgCapNow();
        api.responseJSON(res, 200, { code: 200 });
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

post.apiDoc = {
    summary: 'EDCB に EPG 取得の開始を要求',
    tags: ['edcb'],
    description:
        'EDCB (CtrlCmd) に EPG 取得の開始を要求する。取得の進み具合は動作状況 (/api/edcb/control/activity) に出る。追加・変更・削除と同じ直列キューで実行する。edcb.allowControl が false のときは EDCB へ一切接続せず 403 で拒否する',
    responses: {
        200: { description: '要求した' },
        403: errorResponse('edcb.allowControl が false (EDCB の操作を許可していない)'),
        502: errorResponse('EDCB との通信・応答に失敗'),
        503: errorResponse('EDCB 未設定 (edcb.ctrlUrl) または接続先が tcp:// 以外'),
        default: errorResponse('予期しないエラー'),
    },
};
