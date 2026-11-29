import { Operation } from 'express-openapi';
import * as apid from '../../../../../api';
import ISeriesRepairApiModel from '../../../api/series/ISeriesRepairApiModel';
import { seriesRepairErrorStatus } from '../../../api/series/SeriesRepairErrors';
import container from '../../../ModelContainer';
import * as api from '../../api';

export const post: Operation = async (req, res) => {
    try {
        const model = container.get<ISeriesRepairApiModel>('ISeriesRepairApiModel');
        const option = <apid.SeriesRepairOption>(req.body ?? {});
        api.responseJSON(res, 200, await model.start(option));
    } catch (e) {
        const message = api.getErrorMessage(e);
        const code = seriesRepairErrorStatus(message);
        if (code === null) api.responseServerError(res, message);
        else api.responseError(res, { code, message });
    }
};

post.apiDoc = {
    summary: '既存録画の自動メタデータ修復 (話数・サブタイトル・放送回の補完) を開始',
    tags: ['series'],
    description:
        '話数・サブタイトル・放送回が欠けた録画だけを、しょぼいカレンダーの放送予定と作品辞書で補完するバックグラウンドジョブを開始する。' +
        '全録画を再解析はしない。LLM は使わない。手動確定・手動紐付けの録画には書かず、既存の所属は変えない。' +
        '既に実行中なら現在の状態を返すのみ。バックフィル・放送回コメント修復が走っている間は 409 (SeriesMaintenanceIsBusy)。' +
        'システム管理者だけが呼べる (認証有効時)',
    requestBody: {
        content: {
            'application/json': {
                schema: {
                    $ref: '#/components/schemas/SeriesRepairOption',
                },
            },
        },
        required: false,
    },
    responses: {
        200: {
            description: '開始した (または実行中の) 修復の状態',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/SeriesRepairStatus',
                    },
                },
            },
        },
        400: { description: '対象の指定が不正 (seriesIds / recordedIds が必要)' },
        401: { description: '未ログイン (認証有効時)' },
        403: { description: '管理者ではない (認証有効時)' },
        404: { description: '機能が無効' },
        409: { description: '他の保守ジョブ (バックフィル・放送回コメント修復) が実行中' },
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
