import { Operation } from 'express-openapi';
import IToruApiModel from '../../../api/toru/IToruApiModel';
import container from '../../../ModelContainer';
import * as api from '../../api';

export const get: Operation = async (req, res) => {
    try {
        api.responseJSON(
            res,
            200,
            await container.get<IToruApiModel>('IToruApiModel').ranking(req.query as Record<string, unknown>),
        );
    } catch (error) {
        const message = api.getErrorMessage(error);
        if (message === 'ToruRankingQueryInvalid') api.responseError(res, { code: 400, message });
        else api.responseServerError(res, message);
    }
};
get.apiDoc = {
    summary: '人気番組ランキングを取得',
    tags: ['schedules'],
    responses: { 200: { description: '予約状態を含むランキング' } },
};
