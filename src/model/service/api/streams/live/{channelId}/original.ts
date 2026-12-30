import { Operation } from 'express-openapi';
import { beginPlaybackSession, failPlaybackSession } from '../../../../../api/stream/PlaybackSessionRequest';
import IStreamApiModel from '../../../../../api/stream/IStreamApiModel';
import container from '../../../../../ModelContainer';
import * as api from '../../../../api';
import DirectStreamKeep from '../../../../stream/util/DirectStreamKeep';

/** MPEG-2 TS を mpeg2toh264 用に直接配信する。 */
export const get: Operation = async (req, res) => {
    const streamApiModel = container.get<IStreamApiModel>('IStreamApiModel');
    let result: { streamId: number; stream: NodeJS.ReadableStream } | undefined;
    const lifecycle = new DirectStreamKeep(streamApiModel);
    res.once('close', () => {
        void lifecycle.closeSafely();
    });
    res.once('finish', () => {
        void lifecycle.closeSafely();
    });

    const playbackSession = await beginPlaybackSession(req, res);
    if (playbackSession === null) return;

    try {
        result = await streamApiModel.startLiveOriginalMpeg2Stream({
            playbackSession,
            channelId: api.parseRequestParamInt(req.params.channelId, 'channelId'),
        });
        // ライブ配信は StreamBaseModel の停止タイマー (15 秒) で keep されないと止まる。
        // m2tsll と同じく配信中はサーバ側で keep し続ける (無いと 15 秒で配信が切れ、再生が戻らない)
        if ((await lifecycle.start(result.streamId)) === false) return;
    } catch (err: unknown) {
        failPlaybackSession(playbackSession);
        if (lifecycle.isClosed === true) return;
        api.responseStreamStartError(res, err);
        return;
    }

    if (lifecycle.isClosed === true) return;

    res.setHeader('Content-Type', 'video/mp2t');
    res.status(200);
    const end = (): void => {
        res.end();
    };
    result.stream.on('close', end);
    result.stream.on('end', end);
    result.stream.on('error', end);
    result.stream.pipe(res);
};

get.apiDoc = {
    summary: 'ライブ MPEG-2 オリジナルストリーム',
    tags: ['streams'],
    description: 'tsreadex のみを通した MPEG-2 TS を mpeg2toh264 用に直接配信する。',
    parameters: [
        { $ref: '#/components/parameters/PathChannelId' },
        { $ref: '#/components/parameters/PlaybackSessionId' },
    ],
    responses: {
        200: { description: 'ライブ MPEG-2 TS ストリーム', content: { 'video/mp2t': {} } },
        default: {
            description: '予期しないエラー',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
    },
};
