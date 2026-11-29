import { Operation } from 'express-openapi';
import IToruApiModel from '../../../api/toru/IToruApiModel';
import container from '../../../ModelContainer';
import * as api from '../../api';
import { requireDashboardAdmin } from '../dashboard/DashboardLayoutRouteUtil';

export const post: Operation = async (req, res) => {
    try {
        if ((await requireDashboardAdmin(req, res)) === null) return;
        api.responseJSON(res, 200, await container.get<IToruApiModel>('IToruApiModel').refresh());
    } catch (error) {
        const message = api.getErrorMessage(error);
        if (message === 'ToruFeatureDisabled') api.responseError(res, { code: 503, message });
        else if (message === 'ToruRefreshRateLimited') api.responseError(res, { code: 429, message });
        else if (message === 'ToruRefreshFailed') api.responseError(res, { code: 502, message });
        else api.responseServerError(res, message);
    }
};
post.apiDoc = {
    summary: 'トル数を手動更新',
    tags: ['schedules'],
    description: '管理者が明示的に開始する。15分間隔で制限される。',
    responses: {
        200: { description: '更新受付状態' },
        429: { description: '頻度制限中' },
        503: { description: '機能無効または資格情報不足' },
    },
};
