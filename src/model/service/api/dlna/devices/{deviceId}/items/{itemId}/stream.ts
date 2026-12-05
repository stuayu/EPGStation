import { Operation } from 'express-openapi';
import * as express from 'express';
import { parseServiceId } from '../../../../../../../../util/ExternalServiceUtil';
import { IExternalStreamSourceFactory } from '../../../../../../../dlna/playback/IExternalStreamSource';
import IDlnaApiModel from '../../../../../../../api/dlna/IDlnaApiModel';
import IDlnaDtcpFeed from '../../../../../../../dlna/playback/IDlnaDtcpFeed';
import IDlnaPlaybackProxy from '../../../../../../../dlna/playback/IDlnaPlaybackProxy';
import { DlnaTimeRange } from '../../../../../../../dlna/sidecar/DlnaSidecarProtocol';
import container from '../../../../../../../ModelContainer';
import * as api from '../../../../../../api';

/**
 * クエリの値 (ミリ秒) を整数にする。express-openapi は apiDoc の integer に従ってクエリを数値へ型変換するため、
 * 数値と文字列の両方を受ける。小数・負数・桁あふれ・空文字などは undefined。
 * @param value: unknown
 * @return number | undefined
 */
const parseMilliseconds = (value: unknown): number | undefined => {
    if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
    if (typeof value === 'string' && /^\d{1,15}$/.test(value)) return Number(value);

    return undefined;
};

/**
 * 時間範囲 (startMs / endMs、ミリ秒) を読む。どちらも無ければ null。
 * HTTP の Range ではなく DLNA の TimeSeekRange 用。形が不正なら undefined。
 * @param query: クエリ
 * @return DlnaTimeRange | null | undefined
 */
const parseTimeRange = (query: Record<string, unknown>): DlnaTimeRange | null | undefined => {
    if (query.startMs === undefined && query.endMs === undefined) return null;
    const startMs = parseMilliseconds(query.startMs);
    if (startMs === undefined) return undefined;
    if (query.endMs === undefined) return { startMs, endMs: null };
    const endMs = parseMilliseconds(query.endMs);

    return endMs !== undefined && endMs > startMs ? { startMs, endMs } : undefined;
};

/**
 * 指定したサービスだけを残して応答へ流す。時間指定は、機器が時間シークを広告した DTCP-IP の版だけ。
 */
const serveService = async (
    req: express.Request,
    res: express.Response,
    deviceId: number,
    itemId: number,
    resourceIndex: number,
    serviceId: number,
    timeRange: DlnaTimeRange | null,
): Promise<void> => {
    try {
        const source = await container
            .get<IExternalStreamSourceFactory>('IExternalStreamSourceFactory')
            .create(deviceId, itemId, resourceIndex, serviceId);
        if (timeRange !== null && source.isProtected === false) {
            api.responseError(res, { code: 400, message: 'Invalid parameter' });
            return;
        }
        if (timeRange !== null && source.supportsTimeSeek === false) {
            api.responseError(res, { code: 409, message: 'Unavailable' });
            return;
        }
        res.setHeader('Accept-Ranges', 'none');
        res.setHeader('Content-Type', 'video/mp2t');
        if (req.method === 'HEAD') {
            res.status(200).end();
            return;
        }
        const stream = await source.open(timeRange === null ? null : timeRange.startMs);
        res.status(200);
        res.once('close', () => stream.destroy());
        stream.once('error', () => res.destroy());
        stream.pipe(res);
    } catch (e: unknown) {
        if (res.headersSent) res.destroy();
        else api.responseStreamStartError(res, e);
    }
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
        const serviceId = parseServiceId(req.query.service);
        if (serviceId === null) {
            api.responseError(res, { code: 400, message: 'Invalid parameter' });
            return;
        }
        if (serviceId !== undefined) {
            // 全サービスの録画から、指定のサービスだけを返す (機器のデータを絞って中継するだけで、保存しない)
            await serveService(req, res, deviceId, itemId, resourceIndex, serviceId, timeRange);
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
        {
            name: 'service',
            in: 'query',
            required: false,
            description: '全サービスの録画から再生するサービス (TS の program_number)',
            schema: { type: 'integer', minimum: 1, maximum: 65535 },
        },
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
