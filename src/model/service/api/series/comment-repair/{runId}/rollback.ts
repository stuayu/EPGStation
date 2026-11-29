import { Operation } from 'express-openapi';
import ISeriesCommentRepairApiModel from '../../../../../api/series/ISeriesCommentRepairApiModel';
import { commentRepairErrorStatus } from '../../../../../api/series/SeriesCommentRepairErrors';
import container from '../../../../../ModelContainer';
import * as api from '../../../../api';

export const post: Operation = async (req, res) => {
    try {
        const model = container.get<ISeriesCommentRepairApiModel>('ISeriesCommentRepairApiModel');
        await model.assertAdmin(req.headers.cookie);
        const runId = String(req.params.runId);
        api.responseJSON(res, 200, await model.rollback(runId));
    } catch (e) {
        const message = api.getErrorMessage(e);
        const code = commentRepairErrorStatus(message);
        if (code === null) api.responseServerError(res, message);
        else api.responseError(res, { code, message });
    }
};

post.apiDoc = {
    summary: '放送回コメントの修復の実行を取り消す (ロールバック)',
    tags: ['series'],
    description:
        '指定した実行で行った変更 (録画の放送回の紐付け・話数コメントの移行・新規作成した放送回) を変更前の状態へ戻す。' +
        '戻せるのは最新の実行だけで、一度戻した実行は再度戻せない。修復後に手で変更された項目は戻さず、結果の conflicts に残す。' +
        'システム管理者だけが呼べる (認証有効時)',
    parameters: [
        {
            name: 'runId',
            in: 'path',
            required: true,
            description: '実行 ID (GET /api/series/comment-repair の runs[].runId)',
            schema: {
                type: 'string',
            },
        },
    ],
    responses: {
        200: {
            description: '成功 (ロールバック結果を含む実行情報)',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/SeriesCommentRepairRun',
                    },
                },
            },
        },
        401: { description: '未ログイン (認証有効時)' },
        403: { description: '管理者ではない (認証有効時)' },
        404: { description: '機能が無効、または実行が存在しない' },
        409: { description: '実行中、既に戻し済み、または最新の実行ではない' },
        default: {
            description: '予期しないエラー',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/Error',
                    },
                },
            },
        },
    },
};
