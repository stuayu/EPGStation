import { Operation } from 'express-openapi';
import IDashboardLayoutSettingsModel from '../../../../../api/dashboard/IDashboardLayoutSettingsModel';
import container from '../../../../../ModelContainer';
import * as api from '../../../../api';
import { requireDashboardAdmin, respondDashboardLayoutError } from '../../DashboardLayoutRouteUtil';

export const post: Operation = async (req, res) => {
    try {
        const access = await requireDashboardAdmin(req, res);
        if (access === null) return;
        const body = req.body as { baseRevision?: number };
        if (!Number.isSafeInteger(body?.baseRevision) || (body.baseRevision as number) < 0) {
            api.responseError(res, { code: 400, message: 'DashboardDefaultsInvalidRevision' });
            return;
        }
        const result = await container
            .get<IDashboardLayoutSettingsModel>('IDashboardLayoutSettingsModel')
            .publish(body.baseRevision as number, access.adminId);
        api.responseJSON(res, 200, result);
    } catch (error) {
        respondDashboardLayoutError(res, error);
    }
};

post.apiDoc = {
    summary: 'システム標準レイアウト公開',
    tags: ['dashboard'],
    description:
        '認証有効時は管理者専用。認証無効時は全利用者に許可する。下書き全体を原子的に公開し、公開済みの旧版を履歴へ追加する。',
    requestBody: {
        required: true,
        content: {
            'application/json': { schema: { $ref: '#/components/schemas/DashboardSystemLayoutRevisionOption' } },
        },
    },
    responses: {
        200: {
            description: '公開後の状態',
            content: {
                'application/json': { schema: { $ref: '#/components/schemas/DashboardSystemLayoutSettingsResponse' } },
            },
        },
        401: { description: 'ログインが必要' },
        403: { description: '管理者権限が必要' },
        409: { description: '公開版が他の管理者によって変更された' },
    },
};
