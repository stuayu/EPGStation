import { Operation } from 'express-openapi';
import type { DashboardDevice, DashboardLayout } from '../../../../../../shared/dashboard/DashboardLayoutTypes';
import IDashboardLayoutSettingsModel from '../../../../../api/dashboard/IDashboardLayoutSettingsModel';
import container from '../../../../../ModelContainer';
import * as api from '../../../../api';
import { requireDashboardAdmin, respondDashboardLayoutError } from '../../DashboardLayoutRouteUtil';

export const put: Operation = async (req, res) => {
    try {
        const access = await requireDashboardAdmin(req, res);
        if (access === null) return;
        const body = req.body as { layouts?: Record<DashboardDevice, DashboardLayout>; baseRevision?: number };
        if (
            !Number.isSafeInteger(body?.baseRevision) ||
            (body.baseRevision as number) < 0 ||
            typeof body.layouts !== 'object' ||
            body.layouts === null
        ) {
            api.responseError(res, { code: 400, message: 'DashboardDefaultsInvalidRevision' });
            return;
        }
        const result = await container
            .get<IDashboardLayoutSettingsModel>('IDashboardLayoutSettingsModel')
            .saveDraft(body.layouts, body.baseRevision as number, access.adminId);
        api.responseJSON(res, 200, result);
    } catch (error) {
        respondDashboardLayoutError(res, error);
    }
};

put.apiDoc = {
    summary: 'システム標準レイアウトの下書き保存',
    tags: ['dashboard'],
    description:
        '認証有効時は管理者が標準レイアウトを保存する。認証無効時は全利用者に許可する。公開前は適用値に反映されない。',
    requestBody: {
        required: true,
        content: {
            'application/json': { schema: { $ref: '#/components/schemas/PutDashboardSystemLayoutDraftOption' } },
        },
    },
    responses: {
        200: {
            description: '保存後の状態',
            content: {
                'application/json': { schema: { $ref: '#/components/schemas/DashboardSystemLayoutSettingsResponse' } },
            },
        },
        400: { description: '下書きが不正' },
        401: { description: 'ログインが必要' },
        403: { description: '管理者権限が必要' },
        409: { description: '下書きが他の管理者によって変更された' },
    },
};
