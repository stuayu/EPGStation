import { Operation } from 'express-openapi';
import { beginPlaybackSession, failPlaybackSession } from '../../../../../../../api/stream/PlaybackSessionRequest';
import IStreamApiModel, { StreamResponse } from '../../../../../../../api/stream/IStreamApiModel';
import container from '../../../../../../../ModelContainer';
import * as api from '../../../../../../api';
import { parseServiceId } from '../../../../../../../../util/ExternalServiceUtil';
import { normalizeStreamPlayPosition } from '../../../../../../../../util/StreamPlayPosition';

/** 版の番号 (1 始まりの整数)。不正なら null */
const parseResource = (value: unknown): number | null => {
    const n = Number(value);

    return Number.isSafeInteger(n) && n >= 1 ? n : null;
};

export const get: Operation = async (req, res) => {
    const streamApiModel = container.get<IStreamApiModel>('IStreamApiModel');

    let isClosed = false;
    let result: StreamResponse;
    let keepTimer: ReturnType<typeof setInterval> | undefined;
    let isStopped = false;

    const stop = async (): Promise<void> => {
        if (typeof keepTimer !== 'undefined') clearInterval(keepTimer);
        if (typeof result === 'undefined' || isStopped === true) return;
        isStopped = true;
        await streamApiModel.stop(result.streamId, true, 'client-close');
    };

    // 本文の受信完了でも req.close が発火し得るため、出力レスポンス側で切断を監視する (録画の M2TS-LL と同じ)。
    res.on('close', async () => {
        if (res.writableEnded === true) return;
        isClosed = true;
        await stop();
    });
    // stdout の EOF 後にレスポンスが完了したら、keep タイマーを止めてサーバー側も回収する
    res.once('finish', () => {
        void stop().catch(() => undefined);
    });

    const resourceIndex = parseResource(req.query.resource);
    const serviceId = parseServiceId(req.query.service);
    if (resourceIndex === null || serviceId === null) {
        api.responseError(res, { code: 400, message: 'Invalid parameter' });
        return;
    }
    const streamOption = api.parseStreamModeOrProfile(req, res);
    if (streamOption === null) return;

    const playbackSession = await beginPlaybackSession(req, res);
    if (playbackSession === null) return;

    try {
        result = await streamApiModel.startExternalM2TsLLStream({
            playbackSession,
            deviceId: api.parseRequestParamInt(req.params.deviceId, 'deviceId'),
            itemId: api.parseRequestParamInt(req.params.itemId, 'itemId'),
            resourceIndex,
            serviceId,
            playPosition: normalizeStreamPlayPosition(req.query.ss),
            mode: streamOption.mode,
            profile: streamOption.profile,
            audioTrack: streamOption.audioTrack,
        });
        keepTimer = setInterval(() => {
            try {
                streamApiModel.keep(result.streamId);
            } catch {
                if (typeof keepTimer !== 'undefined') clearInterval(keepTimer);
            }
        }, 10 * 1000);
    } catch (err: unknown) {
        failPlaybackSession(playbackSession);
        api.responseStreamStartError(res, err);
        return;
    }

    if (isClosed !== false) {
        await stop();
        return;
    }

    res.setHeader('Content-Type', 'video/mp2t');
    res.status(200);
    result.stream.on('close', () => res.end());
    result.stream.on('exit', () => res.end());
    result.stream.on('error', () => res.end());
    result.stream.pipe(res);
};

get.apiDoc = {
    summary: '外部機器 (DLNA) の録画を、サーバーで圧縮して M2TS-LL で配信',
    tags: ['dlna'],
    description:
        '機器から受けたデータ (DTCP-IP は復号したもの) をファイルへ保存せず、その場でエンコーダへ流して mpegts.js 向けの MPEG-TS として返す。画質は録画 (元 TS) と同じ mode / profile で選ぶ。ss は機器が時間シークを広告した版だけ指定できる',
    parameters: [
        { name: 'deviceId', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
        { name: 'itemId', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
        { name: 'resource', in: 'query', required: true, schema: { type: 'integer', minimum: 1 } },
        {
            name: 'service',
            in: 'query',
            required: false,
            description:
                '全サービスの録画から再生するサービス (TS の program_number)。GET .../services で一覧を取得する',
            schema: { type: 'integer', minimum: 1, maximum: 65535 },
        },
        { $ref: '#/components/parameters/PlaybackSessionId' },
        { $ref: '#/components/parameters/StreamPlayPosition' },
        { $ref: '#/components/parameters/StreamMode' },
        { $ref: '#/components/parameters/StreamProfile' },
        { $ref: '#/components/parameters/StreamAudioTrack' },
    ],
    responses: {
        200: { description: 'M2TS-LL ストリーム', content: { 'video/mp2t': {} } },
        400: { description: '引数が不正、または開始位置に未対応の版' },
        404: { description: '録画が存在しない' },
        409: { description: '機器または録画が利用できない' },
        502: { description: '上流エラー' },
        503: { description: '同時配信数の上限' },
        default: {
            description: '予期しないエラー',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
    },
};
