import { Operation } from 'express-openapi';
import IToruApiModel from '../../../api/toru/IToruApiModel';
import container from '../../../ModelContainer';
import * as api from '../../api';

export const get: Operation = async (_req, res) => {
    try {
        api.responseJSON(res, 200, await container.get<IToruApiModel>('IToruApiModel').status());
    } catch (error) {
        api.responseServerError(res, api.getErrorMessage(error));
    }
};
get.apiDoc = {
    summary: 'トル数キャッシュ状態を取得',
    tags: ['schedules'],
    responses: { 200: { description: '更新時刻と鮮度' } },
};
