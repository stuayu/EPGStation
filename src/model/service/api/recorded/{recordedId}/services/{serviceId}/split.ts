import { Operation } from 'express-openapi';
import IRecordedApiModel from '../../../../../../api/recorded/IRecordedApiModel';
import container from '../../../../../../ModelContainer';
import * as api from '../../../../../api';

export const post: Operation = async (req, res) => {
    try {
        const recordedId = api.parseRequestParamInt(req.params.recordedId, 'recordedId');
        const serviceId = api.parseRequestParamInt(req.params.serviceId, 'serviceId');
        if (serviceId < 1 || serviceId > 65535) {
            api.responseError(res, { code: 400, message: 'Invalid serviceId' });
            return;
        }
        const splitRecordedId = await container
            .get<IRecordedApiModel>('IRecordedApiModel')
            .splitRecordedService(recordedId, serviceId);
        api.responseJSON(res, 200, { recordedId: splitRecordedId });
    } catch (err: unknown) {
        const message = api.getErrorMessage(err);
        if (['RecordedIdIsNotFound', 'RecordedTsIsNotFound', 'VideoFileIsNotFound'].includes(message))
            api.responseError(res, { code: 404, message });
        else if (['RecordedServiceIdIsInvalid'].includes(message)) api.responseError(res, { code: 400, message });
        else if (
            [
                'RecordedServiceSplitIsNotAllowed',
                'RecordedServiceSplitDiskSpaceIsNotEnough',
                'RecordedFileMutationBusy',
                'TsInfoAnalyzeError',
                'ChannelIsNotFound',
            ].includes(message) ||
            message.startsWith('TsServiceFilterServiceNotFound')
        )
            api.responseError(res, { code: 409, message });
        else api.responseServerError(res, message);
    }
};

post.apiDoc = {
    summary: '全サービス録画からサービスを切り出す',
    tags: ['recorded'],
    description: '録画 ID から元 TS を解決し、指定サービスを新しい録画として保存する。元 TS は変更・削除しない。',
    parameters: [
        { $ref: '#/components/parameters/PathRecordedId' },
        { name: 'serviceId', in: 'path', required: true, schema: { type: 'integer', minimum: 1, maximum: 65535 } },
    ],
    responses: {
        200: {
            description: '切り出した録画 ID',
            content: {
                'application/json': {
                    schema: {
                        type: 'object',
                        required: ['recordedId'],
                        properties: { recordedId: { $ref: '#/components/schemas/RecordedId' } },
                    },
                },
            },
        },
        400: { description: 'サービス ID が不正' },
        404: { description: '録画または TS が存在しない' },
        409: { description: '録画状態またはサービスが切り出し条件を満たさない' },
        default: {
            description: '予期しないエラー',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
    },
};
