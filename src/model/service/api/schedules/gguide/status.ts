import { Operation } from 'express-openapi';
import IGGuideModel from '../../../../gguide/IGGuideModel';
import container from '../../../../ModelContainer';
import * as api from '../../../../service/api';

export const get: Operation = async (_req, res) => {
    try {
        const model = container.get<IGGuideModel>('IGGuideModel');
        api.responseJSON(res, 200, await model.status());
    } catch (error) {
        api.responseServerError(res, api.getErrorMessage(error));
    }
};

get.apiDoc = {
    summary: 'Gガイド連携状態を取得',
    tags: ['schedules'],
    responses: {
        200: {
            description: '有効状態と直近の取得結果',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/GGuideStatus' } } },
        },
        default: {
            description: '状態の取得に失敗',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
    },
};
