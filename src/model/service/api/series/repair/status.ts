import { Operation } from 'express-openapi';
import ISeriesRepairApiModel from '../../../../api/series/ISeriesRepairApiModel';
import container from '../../../../ModelContainer';
import { seriesRepairErrorStatus } from '../../../../api/series/SeriesRepairErrors';
import * as api from '../../../api';

export const get: Operation = async (_req, res) => {
    try {
        const model = container.get<ISeriesRepairApiModel>('ISeriesRepairApiModel');
        api.responseJSON(res, 200, await model.getStatus());
    } catch (e) {
        const message = api.getErrorMessage(e);
        const code = seriesRepairErrorStatus(message);
        if (code === null) api.responseServerError(res, message);
        else api.responseError(res, { code, message });
    }
};

get.apiDoc = {
    summary: '自動メタデータ修復の進捗・直近の実行結果を取得',
    tags: ['series'],
    description:
        '対象件数・処理済み・補完成功・判定不能・一時失敗・手動ロック除外・録画ごとの状態件数・最終実行日時・次回実行予定を返す。' +
        'システム管理者だけが呼べる (認証有効時)',
    responses: {
        200: {
            description: '成功',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/SeriesRepairStatus',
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
