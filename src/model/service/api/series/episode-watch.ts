import { Operation } from 'express-openapi';
import IEpisodeWatchApiModel from '../../../api/series/IEpisodeWatchApiModel';
import IAuthModel from '../../../auth/IAuthModel';
import { getRequestUserId } from '../../../auth/RequestUser';
import container from '../../../ModelContainer';
import * as api from '../../api';

export const get: Operation = async (req, res) => {
    try {
        const userId = await getRequestUserId(req, container.get<IAuthModel>('IAuthModel'));
        const result = await container.get<IEpisodeWatchApiModel>('IEpisodeWatchApiModel').listEpisodeWatch(
            {
                offset: Number(req.query.offset ?? 0),
                limit: Number(req.query.limit ?? 24),
                status: typeof req.query.status === 'undefined' ? undefined : (req.query.status as any),
                isHalfWidth: String(req.query.isHalfWidth) === 'true',
            },
            userId,
        );
        api.responseJSON(res, 200, result);
    } catch (e) {
        const message = api.getErrorMessage(e);
        if (message === 'WatchHistoryFeatureIsDisabled') api.responseError(res, { code: 404, message });
        else api.responseServerError(res, message);
    }
};

get.apiDoc = {
    summary: '話数単位の視聴履歴一覧',
    tags: ['series', 'watch-history'],
    description:
        '視聴状態を持つ話数を最後に更新された順で返す (ファイル単位の視聴履歴一覧とは別)。' +
        '最大進捗の録画情報 (recorded) を付けるので、そのまま再生画面へ渡せる',
    parameters: [
        { $ref: '#/components/parameters/Offset' },
        { $ref: '#/components/parameters/Limit' },
        {
            name: 'status',
            in: 'query',
            description: '視聴状態で絞り込む',
            required: false,
            schema: { type: 'string', enum: ['unwatched', 'watching', 'watched'] },
        },
        { $ref: '#/components/parameters/IsHalfWidth' },
    ],
    responses: {
        200: {
            description: '話数単位の視聴履歴一覧',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/EpisodeWatchRecords' } } },
        },
        404: { description: '視聴履歴機能が無効' },
        default: { description: '失敗' },
    },
};
