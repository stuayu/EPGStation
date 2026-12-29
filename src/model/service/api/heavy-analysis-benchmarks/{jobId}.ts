import { Operation } from 'express-openapi';
import IHeavyAnalysisBenchmarkApiModel from '../../../api/recorded/IHeavyAnalysisBenchmarkApiModel';
import container from '../../../ModelContainer';
import * as api from '../../api';
import { authorizeHeavyAnalysisBenchmark } from '../recorded/HeavyAnalysisBenchmarkRouteUtil';

export const get: Operation = async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
        const denied = await authorizeHeavyAnalysisBenchmark(req.headers.cookie);
        if (denied !== null) {
            api.responseError(res, denied);
            return;
        }
        const jobId = req.params.jobId;
        if (typeof jobId !== 'string' || !/^[a-f0-9-]{36}$/i.test(jobId)) {
            api.responseError(res, { code: 400, message: 'InvalidHeavyAnalysisBenchmarkJobId' });
            return;
        }
        const result = await container
            .get<IHeavyAnalysisBenchmarkApiModel>('IHeavyAnalysisBenchmarkApiModel')
            .get(jobId);
        if (result === null) {
            api.responseError(res, { code: 404, message: 'HeavyAnalysisBenchmarkIsNotFound' });
            return;
        }
        api.responseJSON(res, 200, result);
    } catch (_err: unknown) {
        api.responseError(res, { code: 500, message: 'HeavyAnalysisBenchmarkUnavailable' });
    }
};

get.apiDoc = {
    summary: 'Whisper / OCR の試験状況を取得 (認証有効時は管理者のみ)',
    tags: ['recorded'],
    description: '試験は Operator のメモリー上で管理し、サーバー再起動後は取得できない。',
    parameters: [{ name: 'jobId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
    responses: {
        '200': {
            description: '試験状況',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/HeavyAnalysisBenchmarkStatus' } } },
        },
        '400': { description: 'ジョブ ID が不正' },
        '401': { description: '認証有効時に未ログイン' },
        '403': { description: '認証有効時に管理者権限が不足' },
        '404': { description: '試験ジョブが見つからない' },
    },
};
