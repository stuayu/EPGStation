import { Operation } from 'express-openapi';
import { DASHBOARD_DEVICES } from '../../../../shared/dashboard/DashboardLayoutTypes';
import type { DashboardDevice, DashboardLayout } from '../../../../shared/dashboard/DashboardLayoutTypes';
import IAuthModel from '../../../auth/IAuthModel';
import { getRequestUserId } from '../../../auth/RequestUser';
import IClientSettingsApiModel, {
    DashboardPersonalLayoutEntry,
} from '../../../api/clientSettings/IClientSettingsApiModel';
import container from '../../../ModelContainer';
import * as api from '../../api';
import { getDashboardLayoutResponse, respondDashboardLayoutError } from './DashboardLayoutRouteUtil';

export const get: Operation = async (req, res) => {
    try {
        const { response } = await getDashboardLayoutResponse(req);
        api.responseJSON(res, 200, response);
    } catch (error) {
        respondDashboardLayoutError(res, error);
    }
};

export const put: Operation = async (req, res) => {
    try {
        const auth = container.get<IAuthModel>('IAuthModel');
        const userId = await getRequestUserId(req, auth);
        if (auth.isEnabled() === false || userId === null) {
            api.responseError(res, { code: 401, message: 'DashboardPersonalSettingsAnonymousLocalOnly' });
            return;
        }
        const body = req.body as { changes?: unknown };
        if (
            typeof body !== 'object' ||
            body === null ||
            typeof body.changes !== 'object' ||
            body.changes === null ||
            Array.isArray(body.changes)
        ) {
            api.responseError(res, { code: 400, message: 'DashboardPersonalSettingsInvalid' });
            return;
        }
        const changes = body.changes as Record<string, unknown>;
        if (Object.keys(changes).length !== 1) {
            api.responseError(res, { code: 400, message: 'DashboardPersonalSettingsOneDevicePerWrite' });
            return;
        }
        const [deviceName, rawChange] = Object.entries(changes)[0];
        if (
            !DASHBOARD_DEVICES.includes(deviceName as DashboardDevice) ||
            typeof rawChange !== 'object' ||
            rawChange === null ||
            Array.isArray(rawChange)
        ) {
            api.responseError(res, { code: 400, message: 'DashboardPersonalSettingsInvalid' });
            return;
        }
        const change = rawChange as Record<string, unknown>;
        if (
            !Number.isSafeInteger(change.baseRevision) ||
            (change.baseRevision as number) < 0 ||
            (change.mode !== 'inherit' && change.mode !== 'custom')
        ) {
            api.responseError(res, { code: 400, message: 'DashboardPersonalSettingsInvalid' });
            return;
        }
        const device = deviceName as DashboardDevice;
        const { response: currentResponse } = await getDashboardLayoutResponse(req);
        const value: DashboardPersonalLayoutEntry = {
            mode: change.mode,
            layout: change.mode === 'custom' ? (change.layout as DashboardLayout) : null,
            baseDefaultRevision: (currentResponse.defaults as { revision: number }).revision,
            updatedAt: Date.now(),
            revision: change.baseRevision as number,
        };
        await container
            .get<IClientSettingsApiModel>('IClientSettingsApiModel')
            .putDashboardLayout(userId, device, value, change.baseRevision as number);
        const { response } = await getDashboardLayoutResponse(req);
        api.responseJSON(res, 200, response);
    } catch (error) {
        if (api.getErrorMessage(error) === 'DashboardPersonalLayoutConflict') {
            const { response } = await getDashboardLayoutResponse(req);
            api.responseJSON(res, 409, response);
            return;
        }
        respondDashboardLayoutError(res, error);
    }
};

get.apiDoc = {
    summary: 'ダッシュボードの標準・個人レイアウト取得',
    tags: ['dashboard'],
    description: '公開済みシステム標準、ログインユーザー自身の個人設定、端末別の適用値を返す。下書きは含めない。',
    responses: {
        200: {
            description: 'レイアウト設定',
            content: {
                'application/json': { schema: { $ref: '#/components/schemas/DashboardLayoutSettingsResponse' } },
            },
        },
    },
};
put.apiDoc = {
    summary: '個人ダッシュボードレイアウト保存',
    tags: ['dashboard'],
    description: '認証済みユーザー自身の単一端末レイアウトを revision 比較で保存する。匿名環境はローカル保存を使う。',
    requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/PutDashboardLayoutOption' } } },
    },
    responses: {
        200: {
            description: '保存後のレイアウト',
            content: {
                'application/json': { schema: { $ref: '#/components/schemas/DashboardLayoutSettingsResponse' } },
            },
        },
        400: { description: 'リクエストが不正' },
        401: { description: '認証が必要' },
        409: {
            description: '同一端末の設定が競合',
            content: {
                'application/json': { schema: { $ref: '#/components/schemas/DashboardLayoutSettingsResponse' } },
            },
        },
    },
};
