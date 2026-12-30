import { Operation } from 'express-openapi';
import CaptionSearchApiModel from '../../../api/recorded/CaptionSearchApiModel';
import container from '../../../ModelContainer';
import * as api from '../../api';

export const get: Operation = async (req, res) => {
    try {
        const keyword = typeof req.query.keyword === 'string' ? req.query.keyword.trim() : '';
        if (keyword.length === 0 || Array.from(keyword).length > 100) {
            api.responseError(res, { code: 400, message: 'InvalidCaptionSearchKeyword' });
            return;
        }
        const recordedId = typeof req.query.recordedId === 'undefined' ? undefined : Number(req.query.recordedId);
        if (typeof recordedId === 'number' && (!Number.isSafeInteger(recordedId) || recordedId < 1)) {
            api.responseError(res, { code: 400, message: 'InvalidRecordedId' });
            return;
        }
        if (Array.from(keyword).length < 3 && typeof recordedId === 'undefined') {
            api.responseError(res, { code: 400, message: 'CaptionSearchNeedsRecordedFilter' });
            return;
        }
        const limit = typeof req.query.limit === 'undefined' ? undefined : Number(req.query.limit);
        if (typeof limit === 'number' && (!Number.isSafeInteger(limit) || limit < 1 || limit > 500)) {
            api.responseError(res, { code: 400, message: 'InvalidCaptionSearchLimit' });
            return;
        }
        const model = container.get<CaptionSearchApiModel>('CaptionSearchApiModel');
        api.responseJSON(res, 200, model.search({ keyword, recordedId: recordedId as any, limit }));
    } catch (err: unknown) {
        const message = api.getErrorMessage(err);
        if (message === 'CaptionSearchNeedsRecordedFilter') api.responseError(res, { code: 400, message });
        else api.responseServerError(res, message);
    }
};

get.apiDoc = {
    summary: '録画字幕・文字起こし・テロップを検索',
    tags: ['recorded'],
    description:
        '録画完了後に作成した字幕・文字起こし・OCR 索引を由来付きで検索し、録画内の再生位置を返す。3 文字未満は録画 ID の指定が必要。',
    parameters: [
        { name: 'keyword', in: 'query', required: true, schema: { type: 'string', minLength: 1, maxLength: 100 } },
        { name: 'recordedId', in: 'query', required: false, schema: { type: 'integer', minimum: 1 } },
        { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 500 } },
    ],
    responses: {
        200: {
            description: '字幕検索結果',
            content: {
                'application/json': {
                    schema: { type: 'array', items: { $ref: '#/components/schemas/CaptionSearchResult' } },
                },
            },
        },
        400: { description: '検索条件が不正' },
    },
};
