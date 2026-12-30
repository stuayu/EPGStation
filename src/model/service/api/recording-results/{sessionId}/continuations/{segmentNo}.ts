import { Operation } from 'express-openapi';
import IConfiguration from '../../../../../IConfiguration';
import IRecordedDB from '../../../../../db/IRecordedDB';
import IRecordingSessionDB from '../../../../../db/IRecordingSessionDB';
import container from '../../../../../ModelContainer';
import { acquireRecordingReference } from '../../../../RecordingReferenceScope';
import { serveContinuationFile, responseContinuationReadError } from '../../../../ContinuationFileRead';
import * as api from '../../../../api';

export const get: Operation = async (req, res) => {
    try {
        const sessionId = api.parseRequestParamInt(req.params.sessionId, 'sessionId');
        const segmentNo = api.parseRequestParamInt(req.params.segmentNo, 'segmentNo');
        await serveContinuationFile(
            req,
            res,
            sessionId,
            segmentNo,
            (req.query.isDownload as unknown) === true || req.query.isDownload === 'true',
            {
                config: () => container.get<IConfiguration>('IConfiguration').getConfig(),
                sessions: container.get<IRecordingSessionDB>('IRecordingSessionDB'),
                records: container.get<IRecordedDB>('IRecordedDB'),
                acquire: videoFileId => acquireRecordingReference(videoFileId),
            },
        );
    } catch (err) {
        responseContinuationReadError(res, api.getErrorMessage(err));
    }
};
get.apiDoc = {
    summary: '終了確認済み分割録画断片の読み取り',
    tags: ['recording'],
    description: '元TSの独立断片を読み取り専用で配信。連続録画や内容完全性は保証しない。',
    parameters: [
        { name: 'sessionId', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
        { name: 'segmentNo', in: 'path', required: true, schema: { type: 'integer', minimum: 1, maximum: 8 } },
        { $ref: '#/components/parameters/IsDownload' },
    ],
    responses: {
        200: { description: 'TS', content: { 'video/mp2t': {}, 'application/octet-stream': {} } },
        206: { description: 'Partial content', content: { 'video/mp2t': {}, 'application/octet-stream': {} } },
        404: { description: 'Not found' },
        409: { description: 'Disabled or unconfirmed' },
        416: { description: 'Range not satisfiable' },
        503: { description: 'Busy' },
        default: {
            description: 'Unexpected error',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
    },
};
export const head: Operation = (req, res, next) => get(req, res, next);
head.apiDoc = { ...get.apiDoc, summary: '終了確認済み分割断片のサイズ照会' };
