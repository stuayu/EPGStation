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
        api.responseJSON(res, 200, await service.run(req.body));
    } catch (error: unknown) {
        const message = aiAssistErrorCode(error);
        api.responseError(res, { code: aiAssistErrorStatus(message), message });
    }
};

post.apiDoc = {
    summary: 'AI 補助を実行',
    tags: ['aiAssist'],
    description:
        '確認済みプレビューと照合してから外部 AI API を呼ぶ。検索条件は検証後に返し、録画予約・ルールは作成しない。',
    requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/AiAssistPreviewOption' } } },
    },
    responses: {
        200: {
            description: '検証済みの応答',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/AiAssistRunResult' } } },
        },
        400: { description: '入力・プレビュー・応答が不正' },
        401: { description: 'ログインが必要' },
        403: { description: '機能無効または管理者権限が必要' },
        404: { description: '対象なし' },
        409: { description: 'プレビュー後に送信内容が変化' },
        429: { description: '1 日の上限' },
        502: { description: 'AI API の失敗' },
        503: { description: '上限保存の競合' },
    },
};
