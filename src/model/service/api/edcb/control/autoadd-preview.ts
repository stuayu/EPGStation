import { Operation } from 'express-openapi';
import * as apid from '../../../../../../api';
import { resolveEdcbErrorStatus } from '../../../../api/edcb/EdcbApiErrors';
import IEdcbControlModel from '../../../../api/edcb/IEdcbControlModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';

const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
});

export const post: Operation = async (req, res) => {
    try {
        const model = container.get<IEdcbControlModel>('IEdcbControlModel');
        api.responseJSON(res, 200, await model.searchAutoAddPrograms(<apid.EdcbAutoAddPreviewOption>req.body));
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

post.apiDoc = {
    summary: 'EDCB の自動予約の条件で選ばれる番組を調べる',
    tags: ['edcb'],
    description:
        'id の EDCB の自動予約の条件に、指定した編集 (保存前の変更。キーワード・除外・フラグ・局・ジャンル) を重ねた条件で、EDCB 自身の番組検索 (CtrlCmd の SearchPg) を行い、これから放送される番組を開始が早い順に最大 50 件返す。何も書き込まない (読み取り専用)。POST なのは編集内容を本文で渡すため。録画済みの確認 (重複の除外) は反映されない。edcb.allowControl が false のときは EDCB へ一切接続せず 403 で拒否する',
    requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/EdcbAutoAddPreviewOption' } } },
    },
    responses: {
        200: {
            description: '選ばれる番組',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/EdcbAutoAddMatches' } } },
        },
        400: errorResponse('値が不正'),
        403: errorResponse('edcb.allowControl が false (EDCB の操作を許可していない)'),
        404: errorResponse('指定した自動予約が EDCB に無い'),
        502: errorResponse('EDCB との通信・応答に失敗'),
        503: errorResponse('EDCB 未設定 (edcb.ctrlUrl) または接続先が tcp:// 以外'),
        default: errorResponse('予期しないエラー'),
    },
};
