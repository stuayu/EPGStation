import { Operation } from 'express-openapi';
import IRecordedApiModel from '../../../../../api/recorded/IRecordedApiModel';
import IRecordedDB from '../../../../../db/IRecordedDB';
import IVideoFileDB from '../../../../../db/IVideoFileDB';
import IVideoUtil from '../../../../../api/video/IVideoUtil';
import container from '../../../../../ModelContainer';
import { IExternalServiceProbe } from '../../../../../dlna/playback/ExternalServiceProbe';
import * as api from '../../../../api';

export const put: Operation = async (req, res) => {
    try {
        const recordedId = api.parseRequestParamInt(req.params.recordedId, 'recordedId');
        const serviceId = req.body?.serviceId;
        if (!Number.isSafeInteger(serviceId) || serviceId < 1 || serviceId > 65535) {
            api.responseError(res, { code: 400, message: 'Invalid serviceId' });
            return;
        }
        const recorded = await container.get<IRecordedDB>('IRecordedDB').findId(recordedId);
        if (recorded === null) {
            api.responseError(res, { code: 404, message: 'RecordedIdIsNotFound' });
            return;
        }
        if (recorded.recordAllServices !== true || recorded.isRecording === true) {
            api.responseError(res, { code: 409, message: 'RecordedServiceSelectionIsNotAllowed' });
            return;
        }
        const video = (await container.get<IVideoFileDB>('IVideoFileDB').findRecordedId(recordedId)).find(
            item => item.type === 'ts',
        );
        const filePath =
            video === undefined ? null : container.get<IVideoUtil>('IVideoUtil').getFullFilePathFromVideoFile(video);
        if (filePath === null) {
            api.responseError(res, { code: 404, message: 'VideoFileIsNotFound' });
            return;
        }
        const services = await container.get<IExternalServiceProbe>('IExternalServiceProbe').probeLocalFile(filePath);
        if (!services.services.some(item => item.serviceId === serviceId)) {
            api.responseError(res, { code: 409, message: 'RecordedServiceIsNotFound' });
            return;
        }
        await container.get<IRecordedApiModel>('IRecordedApiModel').selectRecordedService(recordedId, serviceId);
        api.responseJSON(res, 200, { code: 200 });
    } catch (err: unknown) {
        const message = api.getErrorMessage(err);
        if (message === 'RecordedIdIsNotFound' || message === 'VideoFileIsNotFound')
            api.responseError(res, { code: 404, message });
        else if (message === 'RecordedServiceIdIsInvalid') api.responseError(res, { code: 400, message });
        else if (message === 'RecordedServiceSelectionIsNotAllowed' || message === 'RecordedServiceIsNotFound')
            api.responseError(res, { code: 409, message });
        else api.responseServerError(res, message);
    }
};

put.apiDoc = {
    summary: '全サービス録画の再生・エンコードに使うサービスを選択',
    tags: ['recorded'],
    parameters: [{ $ref: '#/components/parameters/PathRecordedId' }],
    requestBody: {
        required: true,
        content: {
            'application/json': {
                schema: {
                    type: 'object',
                    required: ['serviceId'],
                    properties: { serviceId: { type: 'integer', minimum: 1, maximum: 65535 } },
                },
            },
        },
    },
    responses: {
        200: { description: '既定サービスを更新しました' },
        400: { description: 'サービス ID が不正' },
        404: { description: '録画または TS が存在しない' },
        409: { description: '録画状態またはサービスが選択条件を満たさない' },
    },
};
