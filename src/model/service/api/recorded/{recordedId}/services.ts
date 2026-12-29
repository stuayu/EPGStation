import { Operation } from 'express-openapi';
import IRecordedDB from '../../../../db/IRecordedDB';
import IVideoFileDB from '../../../../db/IVideoFileDB';
import IVideoUtil from '../../../../api/video/IVideoUtil';
import container from '../../../../ModelContainer';
import { IExternalServiceProbe } from '../../../../dlna/playback/ExternalServiceProbe';
import ITsInfoAnalyzer from '../../../../recorded/ts/ITsInfoAnalyzer';
import * as api from '../../../api';

export const get: Operation = async (req, res) => {
    try {
        const recordedId = api.parseRequestParamInt(req.params.recordedId, 'recordedId');
        const recorded = await container.get<IRecordedDB>('IRecordedDB').findId(recordedId);
        if (recorded === null) {
            api.responseError(res, { code: 404, message: 'RecordedIdIsNotFound' });
            return;
        }
        if (recorded.recordAllServices !== true) {
            api.responseError(res, { code: 409, message: 'RecordedIsNotAllServices' });
            return;
        }
        const videos = await container.get<IVideoFileDB>('IVideoFileDB').findRecordedId(recordedId);
        const video = videos.find(item => item.type === 'ts');
        if (video === undefined) {
            api.responseError(res, { code: 404, message: 'VideoFileIsNotFound' });
            return;
        }
        const filePath = container.get<IVideoUtil>('IVideoUtil').getFullFilePathFromVideoFile(video);
        if (filePath === null) {
            api.responseError(res, { code: 404, message: 'VideoFileIsNotFound' });
            return;
        }
        const services = await container.get<IExternalServiceProbe>('IExternalServiceProbe').probeLocalFile(filePath);
        if (services.services.some(item => item.serviceId === recorded.recordedServiceId)) {
            services.defaultServiceId = recorded.recordedServiceId;
        }
        const analyzer = container.get<ITsInfoAnalyzer>('ITsInfoAnalyzer');
        for (const service of services.services) {
            try {
                const info = await analyzer.analyze(filePath, { expectedServiceId: service.serviceId });
                service.programName = info.eventName ?? null;
                service.programStartAt = info.eventStartAt ?? null;
            } catch {
                service.programName = null;
                service.programStartAt = null;
            }
        }
        api.responseJSON(res, 200, services);
    } catch (err: unknown) {
        api.responseServerError(res, api.getErrorMessage(err));
    }
};

get.apiDoc = {
    summary: '全サービス録画に含まれるサービス一覧',
    tags: ['recorded'],
    description: '録画 ID に紐づく TS を読み取り専用で調べ、サービス名・映像・音声の有無を返す。',
    parameters: [{ $ref: '#/components/parameters/PathRecordedId' }],
    responses: {
        200: { description: 'サービス一覧' },
        404: { description: '録画または TS が存在しない' },
        409: { description: '全サービス録画ではない' },
        default: {
            description: '予期しないエラー',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
    },
};
