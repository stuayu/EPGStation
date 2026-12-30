import { Operation } from 'express-openapi';
import { readCookie } from '../../../../auth/SessionToken';
import { SESSION_COOKIE_NAME } from '../../../../auth/SessionCookie';
import IAuthModel from '../../../../auth/IAuthModel';
import IAppSettingDB from '../../../../db/IAppSettingDB';
import ProtectedSourceSettings, {
    InvalidSourceProfileSelection,
    SOURCE_PROFILE_SETTING_KEY,
} from '../../../../dlna/protected/ProtectedSourceSettings';
import IConfiguration from '../../../../IConfiguration';
import { isFeatureEnabled } from '../../../../FeatureFlags';
import container from '../../../../ModelContainer';
import * as api from '../../../api';

export const decideDtcpSourceAdminAccess = (
    authEnabled: boolean,
    user: { role: string } | null,
): { code: 401 | 403; message: 'Unauthorized' | 'Forbidden' } | null => {
    if (!authEnabled) return null;
    if (user === null) return { code: 401, message: 'Unauthorized' };
    if (user.role !== 'admin') return { code: 403, message: 'Forbidden' };
    return null;
};

export const sourceSettingOperation =
    (
        dependencies: {
            auth: () => Pick<IAuthModel, 'isEnabled' | 'verify'>;
            visible: () => boolean;
            settings: () => ProtectedSourceSettings;
        },
        method: 'get' | 'put',
    ): Operation =>
    async (req, res) => {
        res.setHeader('Cache-Control', 'private, no-store');
        try {
            const auth = dependencies.auth();
            const authEnabled = auth.isEnabled();
            const user = authEnabled ? await auth.verify(readCookie(req.headers.cookie, SESSION_COOKIE_NAME)) : null;
            const denied = decideDtcpSourceAdminAccess(authEnabled, user);
            if (denied !== null) {
                api.responseError(res, denied);
                return;
            }
            if (!dependencies.visible()) {
                api.responseError(res, { code: 404, message: 'SystemSettingsFeatureIsDisabled' });
                return;
            }
            const settings = dependencies.settings();
            const result = method === 'get' ? await settings.get() : await settings.update(req.body);
            api.responseJSON(res, 200, result);
        } catch (error) {
            if (error instanceof InvalidSourceProfileSelection) {
                api.responseError(res, { code: 400, message: 'InvalidSourceProfileSelection' });
                return;
            }
            // Persistence and integration failures must never echo request fields or underlying error text.
            api.responseError(res, { code: 500, message: 'SourceSettingsUnavailable' });
        }
    };

const dependencies = {
    auth: () => container.get<IAuthModel>('IAuthModel'),
    visible: () => isFeatureEnabled(container.get<IConfiguration>('IConfiguration').getConfig(), 'systemSettings'),
    settings: () => {
        const db = container.get<IAppSettingDB>('IAppSettingDB');
        return new ProtectedSourceSettings({
            read: async () => (await db.getEntry(SOURCE_PROFILE_SETTING_KEY))?.value,
            write: async selection => db.upsert({ [SOURCE_PROFILE_SETTING_KEY]: selection }),
        });
    },
};

export const get = sourceSettingOperation(dependencies, 'get');
export const put = sourceSettingOperation(dependencies, 'put');
const responses = {
    200: { description: '送出は無効。登録済みの参照選択と参照候補のみ' },
    default: { description: '失敗' },
};
get.apiDoc = {
    summary: '保護送出プロファイルの選択状況',
    description: '認証有効時は管理者専用。認証無効時は全利用者に許可する。systemSettings が無効なら 404。',
    tags: ['settings'],
    responses,
};
put.apiDoc = {
    summary: '保護送出プロファイル参照の下書きを保存',
    description: '認証有効時は管理者専用。認証無効時は全利用者に許可する。systemSettings が無効なら 404。',
    tags: ['settings'],
    requestBody: {
        required: true,
        content: { 'application/json': { schema: { type: 'object' } } },
    },
    responses,
};
