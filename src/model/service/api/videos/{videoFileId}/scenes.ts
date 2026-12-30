import { Operation } from 'express-openapi';
import IVideoApiModel from '../../../../api/video/IVideoApiModel';
import container from '../../../../ModelContainer';
import * as api from '../../../api';

export const get: Operation = async (req, res) => {
    const videoApiModel = container.get<IVideoApiModel>('IVideoApiModel');
    try {
        const sceneSearch = await videoApiModel.getSceneSearch(
            api.parseRequestParamInt(req.params.videoFileId, 'videoFileId'),
        );
        api.responseJSON(res, 200, sceneSearch);
    } catch (err: unknown) {
        const message = api.getErrorMessage(err);
        if (message === 'VideoFileIsUndefined') api.responseError(res, { code: 404, message });
        else api.responseServerError(res, message);
    }
};

get.apiDoc = {
    summary: '録画シーンタイル',
    tags: ['videos'],
    description: '録画完了後に生成された10秒刻みのシーンタイルと時刻一覧を返す。生成前は null。',
    parameters: [{ $ref: '#/components/parameters/PathVideoFileId' }],
    responses: {
        200: {
            description: 'シーンタイル情報。未生成時は null',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/VideoSceneSearch' } } },
        },
        404: { description: '指定された録画ファイルが存在しません' },
        default: { description: '予期しないエラー' },
    },
};
