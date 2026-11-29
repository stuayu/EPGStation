import { Operation } from 'express-openapi';
import * as apid from '../../../../../api';
import ISeriesCommentRepairApiModel from '../../../api/series/ISeriesCommentRepairApiModel';
import { commentRepairErrorStatus } from '../../../api/series/SeriesCommentRepairErrors';
import container from '../../../ModelContainer';
import * as api from '../../api';

export const get: Operation = async (req, res) => {
    try {
        const model = container.get<ISeriesCommentRepairApiModel>('ISeriesCommentRepairApiModel');
        await model.assertAdmin(req.headers.cookie);
        api.responseJSON(res, 200, await model.getStatus());
    } catch (e) {
        respondError(res, e);
    }
};

get.apiDoc = {
    summary: '放送回コメントの修復の状態を取得',
    tags: ['series'],
    description:
        '修復の進捗 (実行中か・処理済みの作品数)、最新の実行結果、実行履歴、続きから再開できる実行 ID、' +
        '最新のドライラン結果を返す。システム管理者だけが呼べる (認証有効時)',
    responses: {
        200: {
            description: '成功',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/SeriesCommentRepairStatus',
                    },
                },
            },
        },
        401: { description: '未ログイン (認証有効時)' },
        403: { description: '管理者ではない (認証有効時)' },
        404: { description: '機能が無効' },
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

export const post: Operation = async (req, res) => {
    try {
        const model = container.get<ISeriesCommentRepairApiModel>('ISeriesCommentRepairApiModel');
        await model.assertAdmin(req.headers.cookie);
        const option = <apid.SeriesCommentRepairOption>(req.body ?? {});
        api.responseJSON(res, 200, await model.start(option));
    } catch (e) {
        respondError(res, e);
    }
};

post.apiDoc = {
    summary: '放送回コメントの修復を開始 (ドライランを含む)',
    tags: ['series'],
    description:
        '旧データ (話数に入った放送回コメント) を放送回へ移し替える修復を開始する。' +
        '録画ごとに放送局・放送開始時刻でしょぼいカレンダーを再照会し、自局の放送予定が引けた録画だけ放送回へ紐付ける。' +
        '話数コメントが再取得した放送回コメントと一致した場合だけ、その話数コメントを空にする。' +
        '手動で編集した話数コメントは一切変更しない。照会に失敗した録画は保留し、旧データを消さない。' +
        'dryRun: true は DB を変えず判定結果だけを作る。中断した実行があれば続きから再開する (restart: true で先頭から)。' +
        '処理はバックグラウンドで進むため、進捗は GET /api/series/comment-repair で追う。' +
        'システム管理者だけが呼べる (認証有効時)',
    requestBody: {
        required: false,
        content: {
            'application/json': {
                schema: {
                    $ref: '#/components/schemas/SeriesCommentRepairOption',
                },
            },
        },
    },
    responses: {
        200: {
            description: '成功 (開始時点の状態)',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/SeriesCommentRepairStatus',
                    },
                },
            },
        },
        400: { description: 'リクエストが不正 (seriesIds が空など)' },
        401: { description: '未ログイン (認証有効時)' },
        403: { description: '管理者ではない (認証有効時)' },
        404: { description: '機能が無効' },
        409: { description: 'バックフィル実行中、または再開できる実行があるのに seriesIds を指定した' },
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

/**
 * 業務エラーは HTTP ステータスへ対応づけ、それ以外は 500 にする
 * @param res: express の Response
 * @param e: unknown
 */
function respondError(res: Parameters<typeof api.responseServerError>[0], e: unknown): void {
    const message = api.getErrorMessage(e);
    const code = commentRepairErrorStatus(message);
    if (code === null) api.responseServerError(res, message);
    else api.responseError(res, { code, message });
}
