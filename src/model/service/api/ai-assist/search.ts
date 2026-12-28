import { Operation } from 'express-openapi';
import IAiAssistService from '../../../aiAssist/IAiAssistService';
import container from '../../../ModelContainer';
import * as api from '../../api';
import { aiAssistErrorCode, aiAssistErrorStatus, authorizeAiAssistRequest } from './AiAssistRoute';

export const post: Operation = async (req, res) => {
    const authorization = await authorizeAiAssistRequest(req);
    if (authorization !== null) {
        api.responseError(res, authorization);
        return;
    }
    try {
        const service = container.get<IAiAssistService>('IAiAssistService');
        api.responseJSON(res, 200, await service.search(req.body?.option));
    } catch (error: unknown) {
        const message = aiAssistErrorCode(error);
        api.responseError(res, { code: aiAssistErrorStatus(message), message });
    }
};

post.apiDoc = {
    summary: '検証済み AI 条件で番組を検索',
    tags: ['aiAssist'],
    description:
        'ユーザーが編集した検索条件を許可リストと登録済み局 ID で検証して通常検索を実行する。予約・ルールは作成しない。',
    requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/AiAssistSearchOption' } } },
    },
    responses: {
        200: {
            description: '検索結果',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/AiAssistSearchResult' } } },
        },
        400: { description: '検索条件が不正' },
        401: { description: 'ログインが必要' },
        403: { description: '自然文検索が無効または権限がない' },
    },
};
