import { Operation } from 'express-openapi';
import * as apid from '../../../../../api';
import ICaptureApiModel from '../../../api/capture/ICaptureApiModel';
import IAuthModel from '../../../auth/IAuthModel';
import { getRequestUserId } from '../../../auth/RequestUser';
import container from '../../../ModelContainer';
import * as api from '../../api';

export const get: Operation = async (req, res) => {
    try {
        const userId = await getRequestUserId(req, container.get<IAuthModel>('IAuthModel'));
        const by = (typeof req.query.by === 'string' ? req.query.by : 'series') as apid.CaptureAlbumBy;
        api.responseJSON(res, 200, await container.get<ICaptureApiModel>('ICaptureApiModel').getAlbums(userId, by));
    } catch (err: unknown) {
        api.responseServerError(res, api.getErrorMessage(err));
    }
};

get.apiDoc = {
    summary: 'キャプチャのアルバム集計',
    tags: ['captures'],
    description: 'シリーズ別 (series) / 番組別 (program) / 話数別 (episode) に集計する。キーが無いキャプチャは対象外',
    parameters: [
        {
            name: 'by',
            in: 'query',
            schema: { type: 'string', enum: ['series', 'program', 'episode'], default: 'series' },
        },
    ],
    responses: {
        200: {
            description: 'アルバム一覧',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/CaptureAlbumItems' } } },
        },
        default: {
            description: '予期しないエラー',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
    },
};
