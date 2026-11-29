import { Request, Response } from 'express';
import IAuthModel from '../../../auth/IAuthModel';
import { getRequestUserId } from '../../../auth/RequestUser';
import { SESSION_COOKIE_NAME } from '../../../auth/SessionCookie';
import { readCookie } from '../../../auth/SessionToken';
import IClientSettingsApiModel from '../../../api/clientSettings/IClientSettingsApiModel';
import IDashboardLayoutSettingsModel from '../../../api/dashboard/IDashboardLayoutSettingsModel';
import container from '../../../ModelContainer';
import * as api from '../../api';

export async function getDashboardLayoutResponse(
    req: Request,
): Promise<{ response: Record<string, unknown>; userId: number | null }> {
    const auth = container.get<IAuthModel>('IAuthModel');
    const userId = await getRequestUserId(req, auth);
    const [defaults, personal] = await Promise.all([
        container.get<IDashboardLayoutSettingsModel>('IDashboardLayoutSettingsModel').getPublished(),
        container.get<IClientSettingsApiModel>('IClientSettingsApiModel').getDashboardLayouts(userId),
    ]);
    const devices = ['desktop', 'tablet', 'mobile'] as const;
    const effective = Object.fromEntries(
        devices.map(device => {
            const entry = personal[device];
            const source =
                entry.mode === 'custom' && entry.layout !== null
                    ? 'personal'
                    : defaults.revision > 0
                      ? 'system'
                      : 'builtin';
            return [
                device,
                {
                    source,
                    revision: source === 'personal' ? entry.revision : defaults.revision,
                    layout: source === 'personal' ? entry.layout : defaults.layouts[device],
                },
            ];
        }),
    );
    return {
        userId,
        response: {
            authMode: userId === null ? 'anonymous' : 'authenticated',
            defaults,
            personal,
            effective,
        },
    };
}

export async function requireDashboardAdmin(req: Request, res: Response): Promise<number | null> {
    const auth = container.get<IAuthModel>('IAuthModel');
    if (auth.isEnabled() === false) {
        api.responseError(res, { code: 403, message: 'DashboardLayoutAdminRequired' });
        return null;
    }
    const status = await auth.getStatus(readCookie(req.headers.cookie, SESSION_COOKIE_NAME));
    if (status.user?.role !== 'admin') {
        api.responseError(res, { code: status.user === null ? 401 : 403, message: 'DashboardLayoutAdminRequired' });
        return null;
    }
    return status.user.id;
}

export function respondDashboardLayoutError(res: Response, error: unknown): void {
    const message = api.getErrorMessage(error);
    if (message.includes('Conflict')) api.responseError(res, { code: 409, message });
    else if (message.includes('HistoryNotFound')) api.responseError(res, { code: 404, message });
    else if (message.startsWith('Dashboard') || message.startsWith('AppSettingInvalid'))
        api.responseError(res, { code: 400, message });
    else api.responseServerError(res, message);
}
