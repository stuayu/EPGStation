import { Operation } from 'express-openapi';
import IAuthModel from '../../../../auth/IAuthModel';
import { getRequestUserId } from '../../../../auth/RequestUser';
import container from '../../../../ModelContainer';
import IPlaybackSessionManageModel from '../../../playback/IPlaybackSessionManageModel';
import * as api from '../../../api';

export const get: Operation = async (req, res) => {
    try {
        const auth = container.get<IAuthModel>('IAuthModel');
        const userId = await getRequestUserId(req, auth);
        const session =
            auth.isEnabled() && userId === null
                ? null
                : container
                      .get<IPlaybackSessionManageModel>('IPlaybackSessionManageModel')
                      .get(String(req.params.playbackSessionId), userId);
        if (session === null) {
            api.responseError(res, { code: 404, message: 'Playback session not found' });
            return;
        }
        api.responseJSON(res, 200, session);
    } catch (err: unknown) {
        api.responseServerError(res, api.getErrorMessage(err));
    }
};
get.apiDoc = {
    summary: '再生セッションの状態と診断を取得',
    tags: ['playback'],
    parameters: [{ $ref: '#/components/parameters/PathPlaybackSessionId' }],
    responses: { 200: { description: '状態と最新診断' }, 404: { description: 'セッションが存在しない' } },
};
