import { Operation } from 'express-openapi';
import IRecordingSessionDB from '../../../../db/IRecordingSessionDB';
import IIPCClient from '../../../../ipc/IIPCClient';
import container from '../../../../ModelContainer';
import * as api from '../../../api';

export const get: Operation = async (req, res) => {
    try {
        const sessionId = api.parseRequestParamInt(req.params.sessionId, 'sessionId');
        const session = await container.get<IRecordingSessionDB>('IRecordingSessionDB').findById(sessionId);
        if (!session || session.recordedId === null) {
            api.responseError(res, { code: 404, message: 'RecordingSessionIsNotFound' });
            return;
        }
        const status = await container
            .get<IIPCClient>('IIPCClient')
            .recorded.getContinuationMergeStatus(session.recordedId, sessionId);
        api.responseJSON(res, 200, { status: status ?? undefined });
    } catch (err) {
        api.responseServerError(res, api.getErrorMessage(err));
    }
};

export const post: Operation = async (req, res) => {
    try {
        const sessionId = api.parseRequestParamInt(req.params.sessionId, 'sessionId');
        const session = await container.get<IRecordingSessionDB>('IRecordingSessionDB').findById(sessionId);
        if (!session || session.recordedId === null) {
            api.responseError(res, { code: 404, message: 'RecordingSessionIsNotFound' });
            return;
        }
        if (session.state !== 'FINISHED' || session.endReason !== 'storage-segmented') {
            api.responseError(res, { code: 409, message: 'ContinuationMergeSessionUnavailable' });
            return;
        }
        const result = await container
            .get<IIPCClient>('IIPCClient')
            .recorded.startContinuationMerge(session.recordedId, sessionId);
        api.responseJSON(res, 202, result);
    } catch (err) {
        const message = api.getErrorMessage(err);
        if (['RecordingFileReferenceBusy', 'ContinuationMergeDisabled', 'ContinuationMergeBusy'].includes(message))
            api.responseError(res, { code: 409, message });
        else api.responseServerError(res, message);
    }
};

const sessionParameter = { name: 'sessionId', in: 'path', required: true, schema: { type: 'integer' } };
const error = {
    description: 'Unexpected error',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
};
get.apiDoc = {
    summary: 'Get explicit continuation merge job status',
    tags: ['recording'],
    parameters: [sessionParameter],
    responses: {
        200: {
            description: 'Current Operator job status (empty after restart or no job)',
            content: {
                'application/json': {
                    schema: {
                        type: 'object',
                        properties: {
                            status: { $ref: '#/components/schemas/ContinuationMergeStatus' },
                        },
                    },
                },
            },
        },
        404: { description: 'Recording session not found' },
        default: error,
    },
};
post.apiDoc = {
    summary: 'Request verified AV-only derivative of preserved recording segments',
    tags: ['recording'],
    parameters: [sessionParameter],
    responses: {
        202: {
            description: 'Accepted; use GET for result. Originals retained.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ContinuationMergeStatus' } } },
        },
        404: { description: 'Recording session not found' },
        409: { description: 'Disabled, busy or session unavailable' },
        default: error,
    },
};
