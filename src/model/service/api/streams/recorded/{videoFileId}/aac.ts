import { Operation } from 'express-openapi';
import { beginPlaybackSession, failPlaybackSession } from '../../../../../api/stream/PlaybackSessionRequest';
import IStreamApiModel, { StreamResponse } from '../../../../../api/stream/IStreamApiModel';
import container from '../../../../../ModelContainer';
import * as api from '../../../../api';
import { normalizeStreamPlayPosition } from '../../../../../../util/StreamPlayPosition';

/**
 * 録画音声を ADTS 形式の AAC として配信する
 * @param req: express.Request
 * @param res: express.Response
 */
export const get: Operation = async (req, res) => {
    const streamApiModel = container.get<IStreamApiModel>('IStreamApiModel');
    let result: StreamResponse | undefined;
    let keepTimer: ReturnType<typeof setInterval> | undefined;
    let closed = false;
    let stopped = false;
    const stop = async () => {
        if (typeof keepTimer !== 'undefined') clearInterval(keepTimer);
        if (typeof result === 'undefined' || stopped) return;
        stopped = true;
        await streamApiModel.stop(result.streamId, true, 'client-close');
    };
    const stopSafely = () => {
        void stop().catch(() => undefined);
    };
    res.once('close', () => {
        closed = true;
        stopSafely();
    });
    res.once('finish', stopSafely);

    const query = api.parseAudioOnlyQuery(req, res);
    if (query === null) return;
    const playbackSession = await beginPlaybackSession(req, res);
    if (playbackSession === null) return;

    try {
        const started = await streamApiModel.startRecordedAacStream({
            playbackSession,
            videoFileId: api.parseRequestParamInt(req.params.videoFileId, 'videoFileId'),
            playPosition: normalizeStreamPlayPosition(req.query.ss),
            audioTrack: query.audioTrack,
            bitrate: query.bitrate,
        });
        result = started;
        if (closed) {
            await stop();
            return;
        }
        keepTimer = setInterval(() => {
            try {
                streamApiModel.keep(started.streamId);
            } catch {
                if (keepTimer) clearInterval(keepTimer);
            }
        }, 10 * 1000);
    } catch (err: unknown) {
        failPlaybackSession(playbackSession);
        api.responseStreamStartError(res, err);
        return;
    }
    if (typeof result === 'undefined') return;
    res.setHeader('Content-Type', 'audio/aac');
    res.status(200);
    const end = () => {
        stopSafely();
        res.end();
    };
    result.stream.once('end', end);
    result.stream.once('close', end);
    result.stream.once('error', end);
    result.stream.pipe(res);
};

get.apiDoc = {
    summary: '録画 AAC 音声ストリーム',
    tags: ['streams'],
    description: '録画の音声を ADTS 形式で取得する',
    parameters: [
        { $ref: '#/components/parameters/PlaybackSessionId' },
        { $ref: '#/components/parameters/PathVideoFileId' },
        { $ref: '#/components/parameters/AudioOnlyPlayPosition' },
        { $ref: '#/components/parameters/AudioOnlyTrack' },
        { $ref: '#/components/parameters/AudioOnlyBitrate' },
    ],
    responses: {
        200: { description: 'AAC 音声ストリーム', content: { 'audio/aac': {} } },
        default: {
            description: '予期しないエラー',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
    },
};
