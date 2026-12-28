import { Operation } from 'express-openapi';
import { readCookie } from '../../../auth/SessionToken';
import { SESSION_COOKIE_NAME } from '../../../auth/SessionCookie';
import IAuthModel from '../../../auth/IAuthModel';
import { isFeatureEnabled } from '../../../FeatureFlags';
import IConfiguration from '../../../IConfiguration';
import IToruConnectionTestModel from '../../../torne/IToruConnectionTestModel';
import container from '../../../ModelContainer';
import * as api from '../../api';

/**
 * 接続テストの認可。設定系 API (settings/system/dtcp-source) と同じ順序で判定する。
 * 認証が無効な環境では、外部へ認証を試す API を開けないため 403 にする。
 * @return 拒否するなら応答の code と message、許可なら null
 */
export function decideToruTestAccess(input: {
    authEnabled: boolean;
    user: { role: string } | null;
    systemSettingsEnabled: boolean;
}): { code: number; message: string } | null {
    if (input.authEnabled === false) return { code: 403, message: 'Forbidden' };
    if (input.user === null) return { code: 401, message: 'Unauthorized' };
    if (input.user.role !== 'admin') return { code: 403, message: 'Forbidden' };
    if (input.systemSettingsEnabled === false) return { code: 404, message: 'SystemSettingsFeatureIsDisabled' };
    return null;
}

export const post: Operation = async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
        const auth = container.get<IAuthModel>('IAuthModel');
        const config = container.get<IConfiguration>('IConfiguration').getConfig();
        const authEnabled = auth.isEnabled();
        const user = authEnabled ? await auth.verify(readCookie(req.headers.cookie, SESSION_COOKIE_NAME)) : null;
        const denied = decideToruTestAccess({
            authEnabled,
            user,
            systemSettingsEnabled: isFeatureEnabled(config, 'systemSettings'),
        });
        if (denied !== null) {
            api.responseError(res, denied);
            return;
        }
        const result = await container.get<IToruConnectionTestModel>('IToruConnectionTestModel').test(req.body);
        api.responseJSON(res, 200, result);
    } catch (error) {
        // 入力値・応答本文を含みうるため、例外の文面は応答に出さず固定の文言だけを返す
        const message = api.getErrorMessage(error);
        if (message === 'ToruConnectionTestRateLimited') api.responseError(res, { code: 429, message });
        else if (message === 'ToruConnectionTestCredentialsMissing') api.responseError(res, { code: 400, message });
        else api.responseError(res, { code: 500, message: 'ToruConnectionTestUnavailable' });
    }
};

post.apiDoc = {
    summary: 'トル数の認証情報で接続を試す (管理者のみ)',
    tags: ['schedules'],
    description:
        '入力中の値で Torne へ 1 回だけ接続を試す。値は保存しない。伏せ字・未送信の項目は保存済みの値を使う。結果は成功・認証失敗・通信失敗と理由の種類だけを返す。',
    requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/ToruConnectionTestRequest' } } },
    },
    responses: {
        200: {
            description: '試行の結果',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ToruConnectionTestResponse' } } },
        },
        400: { description: '認証情報が空' },
        401: { description: '未ログイン' },
        403: { description: '管理者ではない、または認証が無効' },
        404: { description: '機能が無効' },
        429: { description: '試行の間隔制限中' },
        default: { description: '失敗' },
    },
};
