import { Operation } from 'express-openapi';
import IEpisodeWatchApiModel from '../../../../../api/series/IEpisodeWatchApiModel';
import IAuthModel from '../../../../../auth/IAuthModel';
import { getRequestUserId } from '../../../../../auth/RequestUser';
import container from '../../../../../ModelContainer';
import * as api from '../../../../api';

export const put: Operation = async (req, res) => {
    try {
        const episodeId = api.parseRequestParamInt(req.params.episodeId, 'episodeId');
        const status = req.body?.status;
        if (status !== 'watched' && status !== 'unwatched') throw new Error('InvalidRequestBody');
        const userId = await getRequestUserId(req, container.get<IAuthModel>('IAuthModel'));
        const result = await container
            .get<IEpisodeWatchApiModel>('IEpisodeWatchApiModel')
            .setEpisodeWatch(episodeId, status, userId);
        if (result === null) api.responseError(res, { code: 404, message: 'SeriesEpisodeIsNotFound' });
        else api.responseJSON(res, 200, result);
    } catch (e) {
        const message = api.getErrorMessage(e);
        if (message === 'WatchHistoryFeatureIsDisabled') api.responseError(res, { code: 404, message });
        else if (message === 'InvalidRequestBody') api.responseError(res, { code: 400, message });
        else api.responseServerError(res, message);
    }
};

put.apiDoc = {
    summary: '話数の視聴状態を手動で設定する',
    tags: ['series', 'watch-history'],
    description:
        '話数を「視聴済み」または「未視聴」へ手動で設定する。録画が無い話数でも設定できる。' +
        '手動設定は以降のファイル単位の視聴履歴より新しい場合だけ表示に使われる。Annict へは送らない',
    parameters: [{ name: 'episodeId', in: 'path', required: true, schema: { type: 'integer' } }],
    requestBody: {
        required: true,
        content: {
            'application/json': {
                schema: { $ref: '#/components/schemas/PutEpisodeWatchOption' },
            },
        },
    },
    responses: {
        200: {
            description: '設定後の話数の視聴状態',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/SeriesEpisodeWatch' } } },
        },
        400: { description: 'status が不正' },
        404: { description: '話数が無い / 視聴履歴機能が無効' },
        default: { description: '失敗' },
    },
};
