import { Operation } from 'express-openapi';
import ISeriesQualityInspectionApiModel from '../../../../api/series/ISeriesQualityInspectionApiModel';
import container from '../../../../ModelContainer';
import { seriesRepairErrorStatus } from '../../../../api/series/SeriesRepairErrors';
import * as api from '../../../api';

export const post: Operation = async (_req, res) => {
    try {
        const model = container.get<ISeriesQualityInspectionApiModel>('ISeriesQualityInspectionApiModel');
        await model.cancel();
        api.responseJSON(res, 200, { code: 200 });
    } catch (e) {
        const message = api.getErrorMessage(e);
        const code = seriesRepairErrorStatus(message);
        if (code === null) api.responseServerError(res, message);
        else api.responseError(res, { code, message });
    }
};

post.apiDoc = {
    summary: '実行中の録画品質の自動検査をキャンセル',
    description:
        '処理中のファイルが終わった時点で止まる。残りは状態を保存済みなので、次回の実行で続きから処理する。' +
        'システム管理者だけが呼べる (認証有効時)',
    tags: ['series'],
    responses: {
        200: { description: '成功' },
        401: { description: '未ログイン (認証有効時)' },
        403: { description: '管理者ではない (認証有効時)' },
        404: { description: '機能が無効' },
        default: { description: '失敗' },
    },
};
