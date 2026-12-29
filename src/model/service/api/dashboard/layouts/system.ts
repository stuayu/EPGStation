import { Operation } from 'express-openapi';
import IDashboardLayoutSettingsModel from '../../../../api/dashboard/IDashboardLayoutSettingsModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';
import { requireDashboardAdmin, respondDashboardLayoutError } from '../DashboardLayoutRouteUtil';

export const get: Operation = async (req, res) => {
    try {
        if ((await requireDashboardAdmin(req, res)) === null) return;
        const state = await container
            .get<IDashboardLayoutSettingsModel>('IDashboardLayoutSettingsModel')
            .getAdminState();
        api.responseJSON(res, 200, state);
    } catch (error) {
        respondDashboardLayoutError(res, error);
    }
};

get.apiDoc = {
    summary: 'システム標準レイアウトの下書き・履歴取得',
    tags: ['dashboard'],
    description: '認証有効時は管理者だけに公開済み標準、編集下書き、公開履歴を返す。認証無効時は全利用者に許可する。',
    responses: {
        200: {
            description: '標準レイアウト状態',
            content: {
                'application/json': { schema: { $ref: '#/components/schemas/DashboardSystemLayoutSettingsResponse' } },
            },
        },
        401: { description: 'ログインが必要' },
        403: { description: '管理者権限が必要' },
    },
};
