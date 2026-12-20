import { Operation } from 'express-openapi';
import * as express from 'express';
import * as apid from '../../../../../../api';
import { resolveEdcbErrorStatus } from '../../../../api/edcb/EdcbApiErrors';
import IEdcbRuleSyncModel from '../../../../api/edcb/IEdcbRuleSyncModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';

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

export const get: Operation = async (req, res) => {
    try {
        const model = container.get<IEdcbRuleSyncModel>('IEdcbRuleSyncModel');
        const direction = req.query.direction === 'edcbToRule' ? 'edcbToRule' : 'ruleToEdcb';
        api.responseJSON(res, 200, await model.preview(direction, Number(req.query.id)));
    } catch (err: unknown) {
        respondError(res, err);
    }
};

get.apiDoc = {
    summary: 'ルールと EDCB の自動予約のコピーの下見',
    tags: ['edcb'],
    description:
        'コピーはせず、変換できるか・できない理由・コピー内容の要約を返す。ruleToEdcb は EPGStation のルール ID、edcbToRule は EDCB の自動予約 ID を id に指定する。読み取り専用。edcb.allowControl が false のときは EDCB へ一切接続せず 403 で拒否する',
    parameters: [
        {
            name: 'direction',
            in: 'query',
            required: true,
            schema: { type: 'string', enum: ['ruleToEdcb', 'edcbToRule'] },
        },
        { name: 'id', in: 'query', required: true, schema: { type: 'integer', minimum: 0 } },
    ],
    responses: {
        200: {
            description: 'コピーの下見',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/EdcbRuleCopyPreview' } } },
        },
        400: errorResponse('値が不正'),
        403: errorResponse('edcb.allowControl が false (EDCB の操作を許可していない)'),
        404: errorResponse('コピー元が見つからない'),
        502: errorResponse('EDCB との通信・応答に失敗'),
        503: errorResponse('EDCB 未設定 (edcb.ctrlUrl) または接続先が tcp:// 以外'),
        default: errorResponse('予期しないエラー'),
    },
};

export const post: Operation = async (req, res) => {
    try {
        const model = container.get<IEdcbRuleSyncModel>('IEdcbRuleSyncModel');
        api.responseJSON(res, 200, await model.copy(<apid.EdcbRuleCopyOption>req.body));
    } catch (err: unknown) {
        respondError(res, err);
    }
};

post.apiDoc = {
    summary: 'ルールと EDCB の自動予約をコピーする',
    tags: ['edcb'],
    description:
        'ruleToEdcb: EPGStation のルールを EDCB の自動予約として追加する。edcbToRule: EDCB の自動予約を EPGStation のルールとして追加する。変換できない条件があるときはコピーせず 400 (下見で理由を確認できる)。コピー先を先に作り、disableSource の指定があればコピー元を無効にする (無効にできなければコピー先を削除して元に戻し RolledBack、それにも失敗したら DuplicateRisk)。コピー先 (EDCB の自動予約) はすぐ予約を作るので、二重録画を避けるなら disableSource を指定する。結果は 200 で返し、copied / failure で判断する。edcb.allowControl が false のときは EDCB へ一切接続せず 403 で拒否する',
    requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/EdcbRuleCopyOption' } } },
    },
    responses: {
        200: {
            description: 'コピーの結果',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/EdcbRuleCopyResult' } } },
        },
        400: errorResponse('値が不正・変換できない条件がある'),
        403: errorResponse('edcb.allowControl が false (EDCB の操作を許可していない)'),
        404: errorResponse('コピー元が見つからない'),
        409: errorResponse('同じ検索条件の自動予約がすでに EDCB にある'),
        502: errorResponse('EDCB との通信・応答に失敗'),
        503: errorResponse('EDCB 未設定 (edcb.ctrlUrl) または接続先が tcp:// 以外'),
        default: errorResponse('予期しないエラー'),
    },
};
