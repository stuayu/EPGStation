import { Operation } from 'express-openapi';
import IVideoApiModel from '../../../api/video/IVideoApiModel';
import container from '../../../ModelContainer';
import * as api from '../../api';
import { serveReferencedVideoFile } from '../../RecordedFileReference';
import { acquireRecordingReference } from '../../RecordingReferenceScope';

export const get: Operation = async (req, res) => {
    const videoFileApiModel = container.get<IVideoApiModel>('IVideoApiModel');

    try {
        const id = api.parseRequestParamInt(req.params.videoFileId, 'videoFileId');
        await serveReferencedVideoFile(
            req,
            res,
            async () => videoFileApiModel.getFullFilePath(id),
            'video file is not found',
            req.query.isDownload as any as boolean,
            () => acquireRecordingReference(id),
        );
    } catch (err: unknown) {
        if (api.getErrorMessage(err) === 'RecordingFileReferenceBusy')
            api.responseError(res, { code: 409, message: 'RecordingFileReferenceBusy' });
        else api.responseServerError(res, api.getErrorMessage(err));
    }
};

get.apiDoc = {
    summary: 'ビデオファイル',
    tags: ['videos'],
    description: 'ビデオファイルを取得する',
    parameters: [
        {
            $ref: '#/components/parameters/PathVideoFileId',
        },
        {
            $ref: '#/components/parameters/IsDownload',
        },
    ],
    responses: {
        200: {
            description: 'ビデオファイルを取得しました',
            content: {
                'video/mp2t': {},
                'video/mp4': {},
                'video/x-matroska': {},
                'video/webm': {},
                'application/octet-stream': {},
            },
        },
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

export const del: Operation = async (req, res) => {
    const videoFileApiModel = container.get<IVideoApiModel>('IVideoApiModel');

    try {
        await videoFileApiModel.deleteVideoFile(api.parseRequestParamInt(req.params.videoFileId, 'videoFileId'));
        api.responseJSON(res, 200, { code: 200 });
    } catch (err: unknown) {
        if (
            ['RecordingFileReferenceBusy', 'RecordingFileSharedPath', 'RecordingContinuationRequiresReview'].includes(
                api.getErrorMessage(err),
            )
        )
            api.responseError(res, { code: 409, message: api.getErrorMessage(err) });
        else api.responseServerError(res, api.getErrorMessage(err));
    }
};

del.apiDoc = {
    summary: 'ビデオファイル',
    tags: ['videos'],
    description: 'ビデオファイルを削除する',
    parameters: [
        {
            $ref: '#/components/parameters/PathVideoFileId',
        },
    ],
    responses: {
        200: {
            description: 'ビデオファイルを削除しました',
        },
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
