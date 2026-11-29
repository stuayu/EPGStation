import { Operation } from 'express-openapi';
import IToruApiModel from '../../../api/toru/IToruApiModel';
import container from '../../../ModelContainer';
import * as api from '../../api';

export const get: Operation = async (req, res) => {
    try {
        const model = container.get<IToruApiModel>('IToruApiModel');
        let programIds: number[] | undefined;
        if (typeof req.query.programIds === 'string') {
            const tokens = req.query.programIds.split(',');
            if (
                tokens.length > 500 ||
                tokens.some(token => !/^\d+$/.test(token) || !Number.isSafeInteger(Number(token)))
            ) {
                api.responseError(res, { code: 400, message: 'ToruProgramIdsInvalid' });
                return;
            }
            programIds = tokens.map(Number);
        }
        api.responseJSON(
            res,
            200,
            await model.counts(
                programIds,
                req.query.regionId as number | undefined,
                req.query.groupId as 1 | 2 | 5 | undefined,
            ),
        );
    } catch (error) {
        api.responseServerError(res, api.getErrorMessage(error));
    }
};
get.apiDoc = {
    summary: 'トル数を取得',
    tags: ['schedules'],
    parameters: [
        { in: 'query', name: 'programIds', description: 'カンマ区切りの番組ID。最大500件', schema: { type: 'string' } },
        { in: 'query', name: 'regionId', schema: { type: 'integer', minimum: 10, maximum: 62 } },
        { in: 'query', name: 'groupId', schema: { type: 'integer', enum: [1, 2, 5] } },
    ],
    responses: { 200: { description: '番組ごとのトル数' }, 400: { description: '番組IDが不正' } },
};
