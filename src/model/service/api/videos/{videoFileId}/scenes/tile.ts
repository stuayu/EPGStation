import { Operation } from 'express-openapi';
import IVideoApiModel from '../../../../../api/video/IVideoApiModel';
import container from '../../../../../ModelContainer';
import * as api from '../../../../api';

export const get: Operation = async (req, res) => {
    const videoApiModel = container.get<IVideoApiModel>('IVideoApiModel');
    try {
        const tilePath = await videoApiModel.getSceneTilePath(
            api.parseRequestParamInt(req.params.videoFileId, 'videoFileId'),
        );
        if (tilePath === null) {
            api.responseError(res, { code: 404, message: 'SceneTileIsNotFound' });
            return;
        }
        res.type('image/webp').sendFile(tilePath, err => {
            if (err === undefined || res.headersSent) return;
            if ((err as NodeJS.ErrnoException & { status?: number }).status === 404) {
                api.responseError(res, { code: 404, message: 'SceneTileIsNotFound' });
            } else {
                api.responseServerError(res, api.getErrorMessage(err));
            }
        });
    } catch (err: unknown) {
        const message = api.getErrorMessage(err);
        if (message === 'VideoFileIsUndefined') api.responseError(res, { code: 404, message });
        else api.responseServerError(res, message);
    }
};

get.apiDoc = {
    summary: '録画シーンタイル画像',
    tags: ['videos'],
    description: '録画に紐づいたWebPシーンタイルを返す。通常の録画 API と同じ認証下で配信する。',
    parameters: [{ $ref: '#/components/parameters/PathVideoFileId' }],
    responses: {
        200: {
            description: '320x180フレームのWebPタイル',
            content: { 'image/webp': { schema: { type: 'string', format: 'binary' } } },
        },
        404: { description: '録画またはタイル画像が存在しません' },
        default: { description: '予期しないエラー' },
    },
};
