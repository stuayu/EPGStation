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
        api.responseJSON(res, 200, await service.preview(req.body));
    } catch (error: unknown) {
        const message = aiAssistErrorCode(error);
        api.responseError(res, { code: aiAssistErrorStatus(message), message });
    }
};

post.apiDoc = {
    summary: 'AI 送信内容をプレビュー',
    tags: ['aiAssist'],
    description: '外部 AI API へ送信せず、接続先・モデル・システム指示と送信予定データを返す。API キーは返さない。',
    requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/AiAssistOption' } } },
    },
    responses: {
        200: {
            description: '送信内容',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/AiAssistPreview' } } },
        },
        400: { description: '入力または設定が不正' },
        401: { description: 'ログインが必要' },
        403: { description: '機能無効または管理者権限が必要' },
        404: { description: '対象なし' },
    },
};
