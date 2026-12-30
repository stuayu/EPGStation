import { Operation } from 'express-openapi';
import IDashboardLayoutSettingsModel from '../../../../../api/dashboard/IDashboardLayoutSettingsModel';
import container from '../../../../../ModelContainer';
import * as api from '../../../../api';
import { requireDashboardAdmin, respondDashboardLayoutError } from '../../DashboardLayoutRouteUtil';

export const post: Operation = async (req, res) => {
    try {
        const access = await requireDashboardAdmin(req, res);
        if (access === null) return;
        const body = req.body as { historyId?: number; baseRevision?: number };
        if (
            !Number.isSafeInteger(body?.historyId) ||
            (body.historyId as number) < 1 ||
            !Number.isSafeInteger(body?.baseRevision) ||
            (body.baseRevision as number) < 0
        ) {
            api.responseError(res, { code: 400, message: 'DashboardDefaultsInvalidRevision' });
            return;
        }
        const result = await container
            .get<IDashboardLayoutSettingsModel>('IDashboardLayoutSettingsModel')
            .rollback(body.historyId as number, body.baseRevision as number, access.adminId);
        api.responseJSON(res, 200, result);
    } catch (error) {
        respondDashboardLayoutError(res, error);
    }
};

post.apiDoc = {
    summary: 'システム標準レイアウト履歴から復元',
    tags: ['dashboard'],
    description:
        '認証有効時は管理者専用。認証無効時は全利用者に許可する。選択した公開履歴を新しい revision として公開し、過去の履歴は保持する。',
    requestBody: {
        required: true,
        content: {
            'application/json': { schema: { $ref: '#/components/schemas/RollbackDashboardSystemLayoutOption' } },
        },
    },
    responses: {
        200: {
            description: '復元後の状態',
            content: {
                'application/json': { schema: { $ref: '#/components/schemas/DashboardSystemLayoutSettingsResponse' } },
            },
        },
        401: { description: 'ログインが必要' },
        403: { description: '管理者権限が必要' },
        404: { description: '履歴が存在しない' },
        409: { description: '公開版が他の管理者によって変更された' },
    },
};
