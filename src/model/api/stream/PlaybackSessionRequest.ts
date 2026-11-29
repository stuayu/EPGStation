import { Request, Response } from 'express';
import * as apid from '../../../../api';
import IAuthModel from '../../auth/IAuthModel';
import { getRequestUserId } from '../../auth/RequestUser';
import container from '../../ModelContainer';
import IPlaybackSessionManageModel from '../../service/playback/IPlaybackSessionManageModel';
import * as api from '../../service/api';

/** 配信開始時のセッションを検証し、世代を作成する。 */
export async function beginPlaybackSession(
    req: Request,
    res: Response,
): Promise<apid.PlaybackSessionGeneration | null> {
    const id = req.query.playbackSessionId;
    if (
        id !== undefined &&
        (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))
    ) {
        api.responseError(res, { code: 400, message: 'InvalidPlaybackSessionId' });
        return null;
    }
    try {
        const auth = container.get<IAuthModel>('IAuthModel');
        let userId = await getRequestUserId(req, auth);
        if (auth.isEnabled() && userId === null) {
            const token = typeof req.query.token === 'string' ? req.query.token : null;
            userId = (await auth.verifyMediaToken(token))?.uid ?? null;
        }
        if (auth.isEnabled() && userId === null && id !== undefined) {
            api.responseError(res, { code: 404, message: 'Playback session not found' });
            return null;
        }
        const session = container
            .get<IPlaybackSessionManageModel>('IPlaybackSessionManageModel')
            .begin(id as string | undefined, userId);
        res.setHeader('X-Playback-Session-Id', session.playbackSessionId);
        return session;
    } catch (err: unknown) {
        const message = api.getErrorMessage(err);
        api.responseError(res, { code: message === 'Playback session not found' ? 404 : 503, message });
        return null;
    }
}

/**
 * 開始失敗時の世代を回収する。診断 (STREAM_LIMIT_REACHED / ENCODER_START_FAILED 等) は
 * 生成に失敗した側 (StreamBaseModel) が出すため、ここでは世代を閉じるだけにする。
 * @param session 配信開始時に作った世代
 */
export function failPlaybackSession(session: apid.PlaybackSessionGeneration): void {
    container
        .get<IPlaybackSessionManageModel>('IPlaybackSessionManageModel')
        .stop(session.playbackSessionId, session.generation);
}
