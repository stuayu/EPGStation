import { Operation } from 'express-openapi';
import IWatchHistoryApiModel from '../../../api/video/IWatchHistoryApiModel';
import container from '../../../ModelContainer';
import * as api from '../../api';

export const get: Operation = async (req, res) => {
    try {
        const model = container.get<IWatchHistoryApiModel>('IWatchHistoryApiModel');
        api.responseJSON(res, 200, await model.getViewRanking(req.query as any));
    } catch (err: unknown) {
        const message = api.getErrorMessage(err);
        if (message === 'WatchHistoryFeatureIsDisabled')
            api.responseError(res, { code: 404, message: 'watch history feature is disabled' });
        else api.responseServerError(res, message);
    }
};

get.apiDoc = {
    summary: '視聴完了回数のランキング取得',
    tags: ['watch-history'],
    description:
        '録画ごとの視聴完了回数で並べたランキングを返す。回数と録画情報だけを返し、誰が見たかは返さない。同じ回数は同順位',
    parameters: [
        { $ref: '#/components/parameters/Offset' },
        { $ref: '#/components/parameters/Limit' },
        { $ref: '#/components/parameters/IsHalfWidth' },
    ],
    responses: {
        200: {
            description: '視聴完了回数のランキングを取得しました',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/WatchViewRanking' } } },
        },
        404: { description: '視聴履歴機能が無効' },
        default: {
            description: '予期しないエラー',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
    },
};
