import { Operation } from 'express-openapi';
import * as apid from '../../../../../api';
import ISeriesQualityInspectionApiModel from '../../../api/series/ISeriesQualityInspectionApiModel';
import { seriesRepairErrorStatus } from '../../../api/series/SeriesRepairErrors';
import container from '../../../ModelContainer';
import * as api from '../../api';

export const post: Operation = async (req, res) => {
    try {
        const model = container.get<ISeriesQualityInspectionApiModel>('ISeriesQualityInspectionApiModel');
        const option = <apid.SeriesQualityInspectionOption>(req.body ?? {});
        api.responseJSON(res, 200, await model.start(option));
    } catch (e) {
        const message = api.getErrorMessage(e);
        const code = seriesRepairErrorStatus(message);
        if (code === null) api.responseServerError(res, message);
        else api.responseError(res, { code, message });
    }
};

post.apiDoc = {
    summary: '録画品質の自動検査 (ファイルの存在・形式・再生時間の確認) を開始',
    tags: ['series'],
    description:
        '動画ファイルごとに保存先の確認と ffprobe による軽量検査をするバックグラウンドジョブを開始する。全編デコードはしない。' +
        '検査済みで変化のないファイルは再検査しない。録画中の録画は対象外。保存先が見えないファイルは削除扱いにせず再試行待ちにする。' +
        '既に実行中なら現在の状態を返すのみ。メタデータ修復・バックフィル・放送回コメント修復が走っている間は 409 (SeriesMaintenanceIsBusy)。' +
        'システム管理者だけが呼べる (認証有効時)',
    requestBody: {
        content: {
            'application/json': {
                schema: {
                    $ref: '#/components/schemas/SeriesQualityInspectionOption',
                },
            },
        },
        required: false,
    },
    responses: {
        200: {
            description: '開始した (または実行中の) 検査の状態',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/SeriesQualityInspectionStatus',
                    },
                },
            },
        },
        400: { description: '対象の指定が不正 (seriesIds / recordedIds が必要)' },
        401: { description: '未ログイン (認証有効時)' },
        403: { description: '管理者ではない (認証有効時)' },
        404: { description: '機能が無効' },
        409: { description: '他の保守ジョブが実行中' },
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
