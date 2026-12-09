import { Operation } from 'express-openapi';
import { beginPlaybackSession, failPlaybackSession } from '../../../../../api/stream/PlaybackSessionRequest';
import IStreamApiModel, { StreamResponse } from '../../../../../api/stream/IStreamApiModel';
import container from '../../../../../ModelContainer';
import * as api from '../../../../api';
import DirectStreamKeep from '../../../../stream/util/DirectStreamKeep';
import { normalizeStreamPlayPosition } from '../../../../../../util/StreamPlayPosition';

/**
 * 録画音声を ADTS 形式の AAC として配信する
 * @param req: express.Request
 * @param res: express.Response
 */
export const get: Operation = async (req, res) => {
    const streamApiModel = container.get<IStreamApiModel>('IStreamApiModel');
    let result: StreamResponse | undefined;
    const lifecycle = new DirectStreamKeep(streamApiModel);
    res.once('close', () => {
        void lifecycle.closeSafely();
    });
    res.once('finish', () => {
        void lifecycle.closeSafely();
    });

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
        if ((await lifecycle.start(started.streamId)) === false) return;
    } catch (err: unknown) {
        failPlaybackSession(playbackSession);
        if (lifecycle.isClosed === true) return;
        api.responseStreamStartError(res, err);
        return;
    }
    if (typeof result === 'undefined' || lifecycle.isClosed === true) return;
    res.setHeader('Content-Type', 'audio/aac');
    res.status(200);
    const end = () => {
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
