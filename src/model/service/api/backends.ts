import { Operation } from 'express-openapi';
import IBackendApiModel from '../../api/backend/IBackendApiModel';
import container from '../../ModelContainer';
import * as api from '../api';

export const get: Operation = async (_req, res) => {
    try {
        const model = container.get<IBackendApiModel>('IBackendApiModel');
        api.responseJSON(res, 200, model.getBackends());
    } catch (err: unknown) {
        api.responseServerError(res, api.getErrorMessage(err));
    }
};

get.apiDoc = {
    summary: '受信バックエンドの登録と監視状態を取得',
    tags: ['backends'],
    description: '管理者向けに登録内容と Service のライブ用監視状態を返す。接続先の認証情報は伏せる。',
    responses: {
        200: {
            description: 'バックエンド一覧',
            content: {
                'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/BackendInfo' } } },
            },
        },
        default: {
            description: '予期しないエラー',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
    },
};
