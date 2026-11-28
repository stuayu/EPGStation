import { Operation } from 'express-openapi';
import ISeriesEpisodesApiModel from '../../../../api/series/ISeriesEpisodesApiModel';
import IAuthModel from '../../../../auth/IAuthModel';
import { getRequestUserId } from '../../../../auth/RequestUser';
import container from '../../../../ModelContainer';
import * as api from '../../../api';

export const get: Operation = async (req, res) => {
    try {
        const model = container.get<ISeriesEpisodesApiModel>('ISeriesEpisodesApiModel');
        const id = api.parseRequestParamInt(req.params.seriesId, 'seriesId');
        const userId = await getRequestUserId(req, container.get<IAuthModel>('IAuthModel'));
        const result = await model.list(id, Number(req.query.offset ?? 0), Number(req.query.limit ?? 50), userId);
        if (result) api.responseJSON(res, 200, result);
        else api.responseError(res, { code: 404, message: 'series is not found' });
    } catch (e) {
        const message = api.getErrorMessage(e);
        if (message === 'SeriesLibraryFeatureIsDisabled') api.responseError(res, { code: 404, message });
        else api.responseServerError(res, message);
    }
};
get.apiDoc = {
    summary: 'シリーズの話数別録画候補',
    tags: ['series'],
    parameters: [
        { name: 'seriesId', in: 'path', required: true, schema: { type: 'integer' } },
        { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0 } },
        { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } },
    ],
    responses: { 200: { description: '成功' }, 404: { description: '未検出' }, default: { description: '失敗' } },
};
