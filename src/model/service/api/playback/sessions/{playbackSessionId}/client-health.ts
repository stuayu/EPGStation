import { Operation } from 'express-openapi';
import IAuthModel from '../../../../../auth/IAuthModel';
import { getRequestUserId } from '../../../../../auth/RequestUser';
import container from '../../../../../ModelContainer';
import IPlaybackSessionManageModel from '../../../../playback/IPlaybackSessionManageModel';
import * as api from '../../../../api';

export const post: Operation = async (req, res) => {
    try {
        const auth = container.get<IAuthModel>('IAuthModel');
        const userId = await getRequestUserId(req, auth);
        const model = container.get<IPlaybackSessionManageModel>('IPlaybackSessionManageModel');
        const session =
            auth.isEnabled() && userId === null ? null : model.get(String(req.params.playbackSessionId), userId);
        if (session === null) {
            api.responseError(res, { code: 404, message: 'Playback session not found' });
            return;
        }
        const body: unknown = req.body;
        if (Buffer.byteLength(JSON.stringify(body ?? null), 'utf8') > 2048) {
            api.responseError(res, { code: 413, message: 'Client health too large' });
            return;
        }
        if (typeof body !== 'object' || body === null || Array.isArray(body)) {
            api.responseError(res, { code: 400, message: 'Invalid client health' });
            return;
        }
        const value = body as Record<string, unknown>;
        const detail = value.detail;
        if (
            !Number.isSafeInteger(value.generation) ||
            (value.generation as number) < 1 ||
            typeof detail !== 'object' ||
            detail === null ||
            Array.isArray(detail) ||
            Object.keys(value).some(k => k !== 'generation' && k !== 'detail') ||
            Object.entries(detail).some(
                ([k, v]) =>
                    !/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(k) ||
                    !(v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))),
            )
        ) {
            api.responseError(res, { code: 400, message: 'Invalid client health' });
            return;
        }
        const event = model.emit(String(req.params.playbackSessionId), value.generation as number, {
            origin: 'client',
            severity: 'info',
            certainty: 'unknown',
            errorCode: 'CLIENT_HEALTH',
            message: '再生クライアントの統計を受信しました',
            detail: detail as Record<string, number | boolean | null>,
            recoverable: true,
            retryable: false,
            resolved: false,
        });
        if (event === null) {
            api.responseError(res, { code: 400, message: 'Invalid generation' });
            return;
        }
        api.responseJSON(res, 200, event);
    } catch (err: unknown) {
        api.responseServerError(res, api.getErrorMessage(err));
    }
};
post.apiDoc = {
    summary: '再生クライアントの統計を申告',
    tags: ['playback'],
    parameters: [{ $ref: '#/components/parameters/PathPlaybackSessionId' }],
    requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/PlaybackClientHealth' } } },
    },
    responses: {
        200: { description: '受け付けました' },
        400: { description: '不正な申告' },
        404: { description: 'セッションが存在しない' },
        413: { description: '申告が大きすぎる' },
    },
};
