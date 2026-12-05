import { Operation } from 'express-openapi';
import { beginPlaybackSession, failPlaybackSession } from '../../../../../../../api/stream/PlaybackSessionRequest';
import IStreamApiModel from '../../../../../../../api/stream/IStreamApiModel';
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
        const streamId = await streamApiModel.startExternalHLSStream({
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
        api.responseJSON(res, 200, {
            streamId: streamId,
            playbackSessionId: playbackSession.playbackSessionId,
        });
    } catch (err: unknown) {
        failPlaybackSession(playbackSession);
        api.responseStreamStartError(res, err);
    }
};

get.apiDoc = {
    summary: '外部機器 (DLNA) の録画を、サーバーで圧縮して HLS で配信',
    tags: ['dlna'],
    description:
        '機器から受けたデータ (DTCP-IP は復号したもの) をファイルへ保存せず、その場でエンコーダへ流して HLS (メモリ上) として配信する。再生は返った streamId の m3u8 を使う。画質は録画 (元 TS) と同じ mode / profile で選ぶ。ss は機器が時間シークを広告した版だけ指定できる',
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
        200: {
            description: 'HLS ストリームを開始しました',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/StartStreamInfo' } } },
        },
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
