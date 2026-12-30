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
    // 定義の無いクエリは文字列のまま渡り、真偽値・数値の絞り込みがすべて効かなくなる
    parameters: [
        { in: 'query', name: 'regionId', schema: { type: 'integer', minimum: 10, maximum: 62 } },
        { in: 'query', name: 'groupId', schema: { type: 'integer', enum: [1, 2, 5] } },
        { in: 'query', name: 'startAt', schema: { type: 'integer' } },
        { in: 'query', name: 'endAt', schema: { type: 'integer' } },
        { in: 'query', name: 'range', schema: { type: 'integer' } },
        { in: 'query', name: 'sort', schema: { type: 'string' } },
        { in: 'query', name: 'toruDisplayMode', schema: { type: 'string', enum: ['national', 'local'] } },
        { in: 'query', name: 'offset', schema: { type: 'integer', minimum: 0 } },
        { in: 'query', name: 'limit', schema: { type: 'integer', minimum: 1, maximum: 100 } },
        { in: 'query', name: 'isFree', schema: { type: 'boolean' } },
        { in: 'query', name: 'includeOnAir', schema: { type: 'boolean' } },
        { in: 'query', name: 'genre', schema: { type: 'integer', minimum: 0, maximum: 15 } },
        { in: 'query', name: 'reservation', schema: { type: 'string' } },
        { in: 'query', name: 'groupBroadcasts', schema: { type: 'boolean' } },
    ],
    responses: { 200: { description: '予約状態を含むランキング' } },
};
