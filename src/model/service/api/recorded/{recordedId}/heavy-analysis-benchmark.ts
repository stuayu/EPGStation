import { Operation } from 'express-openapi';
import IHeavyAnalysisBenchmarkApiModel from '../../../../api/recorded/IHeavyAnalysisBenchmarkApiModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';
import { authorizeHeavyAnalysisBenchmark } from '../HeavyAnalysisBenchmarkRouteUtil';

export const post: Operation = async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
        const denied = await authorizeHeavyAnalysisBenchmark(req.headers.cookie);
        if (denied !== null) {
            api.responseError(res, denied);
            return;
        }
        const recordedId = Number(req.params.recordedId);
        if (!Number.isSafeInteger(recordedId) || recordedId < 1) {
            api.responseError(res, { code: 400, message: 'InvalidRecordedId' });
            return;
        }
        const kind = req.body?.kind;
        if (kind !== 'd1' && kind !== 'd2') {
            api.responseError(res, { code: 400, message: 'InvalidHeavyAnalysisKind' });
            return;
        }
        const result = await container
            .get<IHeavyAnalysisBenchmarkApiModel>('IHeavyAnalysisBenchmarkApiModel')
            .start(kind, recordedId);
        api.responseJSON(res, 202, result);
    } catch (err: unknown) {
        const message = api.getErrorMessage(err);
        if (message === 'HeavyAnalysisCommandIsNotConfigured') {
            api.responseError(res, { code: 409, message });
        } else if (message === 'HeavyAnalysisRecordingIsNotCompleted') {
            api.responseError(res, { code: 404, message });
        } else if (message === 'HeavyAnalysisRecordingDurationIsInvalid') {
            api.responseError(res, { code: 400, message });
        } else {
            api.responseError(res, { code: 500, message: 'HeavyAnalysisBenchmarkUnavailable' });
        }
    }
};

post.apiDoc = {
    summary: 'ローカル Whisper / OCR の処理時間を試験する (認証有効時は管理者のみ)',
    tags: ['recorded'],
    description:
        '既存の C2/C3 と同じ Operator 直列キューで、指定した完了録画 1 件を試験する。外部コマンドは config.yml の設定だけを使い、本文から指定できない。結果が番組長の半分以内の場合に限り、同じ設定で自動解析を有効にできる。D1 は字幕の無い録画だけ、D2 は C2 タイルがあるニュース・情報番組だけを受け付ける。',
    parameters: [{ name: 'recordedId', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } }],
    requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/HeavyAnalysisBenchmarkRequest' } } },
    },
    responses: {
        '202': {
            description: '試験をキューへ追加した結果。jobId を使って進捗を取得する',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/HeavyAnalysisBenchmarkStatus' } } },
        },
        '400': { description: '指定が不正、または録画時間を取得できない' },
        '401': { description: '認証有効時に未ログイン' },
        '403': { description: '認証有効時に管理者権限が不足' },
        '404': { description: '完了録画が見つからない' },
        '409': { description: '外部コマンドが config.yml に設定されていない' },
    },
};
