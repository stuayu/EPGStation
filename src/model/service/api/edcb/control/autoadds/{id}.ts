import { Operation } from 'express-openapi';
import * as express from 'express';
import * as apid from '../../../../../../../api';
import { resolveEdcbErrorStatus } from '../../../../../api/edcb/EdcbApiErrors';
import IEdcbControlModel from '../../../../../api/edcb/IEdcbControlModel';
import container from '../../../../../ModelContainer';
import * as api from '../../../../api';

const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
});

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
        await model.chgAutoAdd(api.parseRequestParamInt(req.params.id, 'id'), <apid.EdcbAutoAddChgOption>req.body);
        api.responseJSON(res, 200, { code: 200 });
    } catch (err: unknown) {
        respondError(res, err);
    }
};

put.apiDoc = {
    summary: 'EDCB の自動予約を変更',
    tags: ['edcb'],
    description:
        '指定した EDCB の自動予約の有効/無効 (enabled。false は EDCB の「検索を無効にする」) と優先度だけを変える。ほかの検索条件は EDCB から読んだバイト列のまま書き戻す。追加・変更・削除は 1 本の直列キューで実行する。edcb.allowControl が false のときは EDCB へ一切接続せず 403 で拒否する',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer', minimum: 0 } }],
    requestBody: {
        content: { 'application/json': { schema: { $ref: '#/components/schemas/EdcbAutoAddChgOption' } } },
    },
    responses: {
        200: { description: '変更した' },
        400: errorResponse('変更する項目がない・値が不正'),
        403: errorResponse('edcb.allowControl が false (EDCB の操作を許可していない)'),
        404: errorResponse('指定した自動予約が EDCB に無い'),
        502: errorResponse('EDCB との通信・応答に失敗'),
        503: errorResponse('EDCB 未設定 (edcb.ctrlUrl) または接続先が tcp:// 以外'),
        default: errorResponse('予期しないエラー'),
    },
};

export const del: Operation = async (req, res) => {
    try {
        const model = container.get<IEdcbControlModel>('IEdcbControlModel');
        await model.delAutoAdd(api.parseRequestParamInt(req.params.id, 'id'));
        api.responseJSON(res, 200, { code: 200 });
    } catch (err: unknown) {
        respondError(res, err);
    }
};

del.apiDoc = {
    summary: 'EDCB の自動予約を削除',
    tags: ['edcb'],
    description:
        '指定した EDCB の自動予約を削除する。存在確認 (無ければ 404) してから削除する。この自動予約で作られた予約は残る。追加・変更・削除は 1 本の直列キューで実行する。edcb.allowControl が false のときは EDCB へ一切接続せず 403 で拒否する',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer', minimum: 0 } }],
    responses: {
        200: { description: '削除した' },
        403: errorResponse('edcb.allowControl が false (EDCB の操作を許可していない)'),
        404: errorResponse('指定した自動予約が EDCB に無い'),
        502: errorResponse('EDCB との通信・応答に失敗'),
        503: errorResponse('EDCB 未設定 (edcb.ctrlUrl) または接続先が tcp:// 以外'),
        default: errorResponse('予期しないエラー'),
    },
};
