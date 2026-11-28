import { Operation } from 'express-openapi';
import IAuthModel from '../../../../auth/IAuthModel';
import { getRequestUserId } from '../../../../auth/RequestUser';
import IEpisodeWatchApiModel from '../../../../api/series/IEpisodeWatchApiModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';

export const get: Operation = async (req, res) => {
    try {
        const seriesId = api.parseRequestParamInt(req.params.seriesId, 'seriesId');
        const userId = await getRequestUserId(req, container.get<IAuthModel>('IAuthModel'));
        const result = await container
            .get<IEpisodeWatchApiModel>('IEpisodeWatchApiModel')
            .getSeriesEpisodeWatch(seriesId, userId);
        if (result === null) api.responseError(res, { code: 404, message: 'series is not found' });
        else api.responseJSON(res, 200, result);
    } catch (e) {
        const message = api.getErrorMessage(e);
        if (message === 'WatchHistoryFeatureIsDisabled') api.responseError(res, { code: 404, message });
        else api.responseServerError(res, message);
    }
};

get.apiDoc = {
    summary: 'シリーズの話数ごとの視聴状態',
    tags: ['series', 'watch-history'],
    description:
        '話数に紐付く全録画のファイル単位の視聴履歴と、話数単位の手動設定から視聴状態を返す。' +
        '同じ話数の別局録画・エンコード済み動画のどれかを視聴完了していれば watched。' +
        '手動設定 (PUT /api/series/episodes/{episodeId}/watch) が後の操作ならそれが status になる',
    parameters: [{ name: 'seriesId', in: 'path', required: true, schema: { type: 'integer' } }],
    responses: {
        200: {
            description: '話数ごとの視聴状態',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/SeriesEpisodeWatchResult' } } },
        },
        404: { description: 'シリーズが無い / 視聴履歴機能が無効' },
        default: { description: '失敗' },
    },
};
