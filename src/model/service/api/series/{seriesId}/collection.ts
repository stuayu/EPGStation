import { Operation } from 'express-openapi';
import ISeriesCollectionApiModel from '../../../../api/series/ISeriesCollectionApiModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';

export const get: Operation = async (req, res) => {
    try {
        const model = container.get<ISeriesCollectionApiModel>('ISeriesCollectionApiModel');
        const seriesId = api.parseRequestParamInt(String(req.params.seriesId), 'seriesId');
        const result = await model.get(seriesId);
        if (result) api.responseJSON(res, 200, result);
        else api.responseError(res, { code: 404, message: 'series is not found' });
    } catch (e) {
        const message = api.getErrorMessage(e);
        if (message === 'SeriesLibraryFeatureIsDisabled') api.responseError(res, { code: 404, message });
        else api.responseServerError(res, message);
    }
};
get.apiDoc = {
    summary: 'シリーズの話数ごとの収集状況 (ヒートマップ用)',
    description:
        '話数ごとに saved / alternative / quality-issue / missing / not-aired / unknown を返す。欠番は放送済みと判定できた話数だけ、未放送は欠番にしない。品質異常の話数には EPG の再放送候補を提案として付けるが、予約はしない。検索に失敗した場合は replacementSearchFailed を true にする。',
    tags: ['series'],
    parameters: [{ name: 'seriesId', in: 'path', required: true, schema: { type: 'integer' } }],
    responses: {
        200: { description: '成功' },
        404: { description: '機能無効 / シリーズが存在しない' },
        default: { description: '失敗' },
    },
};
