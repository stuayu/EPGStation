import { Operation } from 'express-openapi';
import IDlnaApiModel from '../../../../../../../api/dlna/IDlnaApiModel';
import IDlnaDtcpFeed from '../../../../../../../dlna/playback/IDlnaDtcpFeed';
import IDlnaPlaybackProxy from '../../../../../../../dlna/playback/IDlnaPlaybackProxy';
import { DlnaTimeRange } from '../../../../../../../dlna/sidecar/DlnaSidecarProtocol';
import container from '../../../../../../../ModelContainer';
import * as api from '../../../../../../api';

/**
 * 時間範囲 (startMs / endMs、ミリ秒) を読む。どちらも無ければ null。
 * HTTP の Range ではなく DLNA の TimeSeekRange 用。形が不正なら undefined。
 * @param query: クエリ
 * @return DlnaTimeRange | null | undefined
 */
const parseTimeRange = (query: Record<string, unknown>): DlnaTimeRange | null | undefined => {
    if (query.startMs === undefined && query.endMs === undefined) return null;
    if (typeof query.startMs !== 'string' || !/^\d{1,15}$/.test(query.startMs)) return undefined;
    const startMs = Number(query.startMs);
    if (query.endMs === undefined) return { startMs, endMs: null };
    if (typeof query.endMs !== 'string' || !/^\d{1,15}$/.test(query.endMs)) return undefined;
    const endMs = Number(query.endMs);

    return endMs > startMs ? { startMs, endMs } : undefined;
};

export const get: Operation = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
        const deviceId = api.parseRequestParamInt(req.params.deviceId, 'deviceId');
        const itemId = api.parseRequestParamInt(req.params.itemId, 'itemId');
        const resourceIndex = Number(req.query.resource);
        if (
            deviceId < 1 ||
            itemId < 1 ||
            !Number.isSafeInteger(resourceIndex) ||
            resourceIndex < 1 ||
            req.query.resource === undefined
        ) {
            api.responseError(res, { code: 400, message: 'Invalid parameter' });
            return;
        }
        const timeRange = parseTimeRange(req.query);
        if (timeRange === undefined) {
            api.responseError(res, { code: 400, message: 'Invalid parameter' });
            return;
        }
        const result = await container
            .get<IDlnaApiModel>('IDlnaApiModel')
            .getPlaybackResource(deviceId, itemId, resourceIndex);
        if (result.status === 'notFound') {
            api.responseError(res, { code: 404, message: 'Not Found' });
        } else if (result.status === 'conflict') {
            api.responseError(res, { code: 409, message: 'Unavailable' });
        } else if (result.status === 'unavailable') {
            api.responseError(res, { code: 502, message: 'Bad Gateway' });
        } else if (timeRange !== null && result.status !== 'dtcp') {
            // 時間指定は DTCP-IP の録画だけ。非保護の中継は HTTP の Range だけを扱うため、黙って全体を返さず拒否する
            api.responseError(res, { code: 400, message: 'Invalid parameter' });
        } else if (result.status === 'dtcp') {
            // DTCP-IP の録画は sidecar で復号したデータを受け口経由で中継する (機器 URL は Service に渡らない)
            await container.get<IDlnaDtcpFeed>('IDlnaDtcpFeed').serve(req, res, {
                deviceId,
                itemId,
                resourceIndex: result.resourceIndex,
                mimeType: result.mimeType,
                timeRange,
            });
        } else if (result.status === 'ok') {
            await container.get<IDlnaPlaybackProxy>('IDlnaPlaybackProxy').stream(req, res, result.url, result.location);
        }
    } catch (e) {
        const message = api.getErrorMessage(e);
        if (message === 'DlnaDisabled') api.responseError(res, { code: 409, message: 'Unavailable' });
        else if (message.startsWith('Invalid route parameter') || message.startsWith('Route parameter is outside'))
            api.responseError(res, { code: 400, message: 'Invalid parameter' });
        else if (!res.headersSent) api.responseError(res, { code: 502, message: 'Bad Gateway' });
        else res.destroy();
    }
};

get.apiDoc = {
    summary: '非保護の DLNA 録画を再生',
    tags: ['dlna'],
    parameters: [
        { name: 'deviceId', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
        { name: 'itemId', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
        { name: 'resource', in: 'query', required: true, schema: { type: 'integer', minimum: 1 } },
        { name: 'startMs', in: 'query', required: false, schema: { type: 'integer', minimum: 0 } },
        { name: 'endMs', in: 'query', required: false, schema: { type: 'integer', minimum: 1 } },
    ],
    responses: {
        200: { description: '録画データ' },
        206: { description: '範囲指定の録画データ' },
        400: { description: '引数が不正 (時間指定は DTCP-IP の録画だけで、endMs は startMs より大きい値)' },
        404: { description: '録画が存在しない' },
        409: { description: '機器または録画が利用できない' },
        416: { description: '範囲指定が不正' },
        502: { description: '上流エラー' },
        503: { description: '同時接続数超過' },
    },
};

export const head: Operation = get;
