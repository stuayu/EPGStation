import { Operation } from 'express-openapi';
import { beginPlaybackSession, failPlaybackSession } from '../../../../../api/stream/PlaybackSessionRequest';
import IStreamApiModel, { StreamResponse } from '../../../../../api/stream/IStreamApiModel';
import container from '../../../../../ModelContainer';
import * as api from '../../../../api';
import DirectStreamKeep from '../../../../stream/util/DirectStreamKeep';
import { normalizeStreamPlayPosition } from '../../../../../../util/StreamPlayPosition';

export const get: Operation = async (req, res) => {
    const streamApiModel = container.get<IStreamApiModel>('IStreamApiModel');

    let result: StreamResponse;
    const lifecycle = new DirectStreamKeep(streamApiModel);

    // GET request close may mean the body was received successfully. Observe the response only.
    res.once('close', () => {
        void lifecycle.closeSafely();
    });
    res.once('finish', () => {
        void lifecycle.closeSafely();
    });

    const streamOption = api.parseStreamModeOrProfile(req, res);
    if (streamOption === null) {
        return;
    }

    const playbackSession = await beginPlaybackSession(req, res);
    if (playbackSession === null) return;

    try {
        result = await streamApiModel.startRecordedWebMStream({
            playbackSession,
            videoFileId: api.parseRequestParamInt(req.params.videoFileId, 'videoFileId'),
            playPosition: normalizeStreamPlayPosition(req.query.ss),
            mode: streamOption.mode,
            profile: streamOption.profile,
            audioTrack: streamOption.audioTrack,
        });
        if ((await lifecycle.start(result.streamId)) === false) return;
    } catch (err: unknown) {
        failPlaybackSession(playbackSession);
        if (lifecycle.isClosed === true) return;
        api.responseStreamStartError(res, err);

        return;
    }

    if (lifecycle.isClosed === true) return;

    res.setHeader('Content-Type', 'video/webm');
    res.status(200);

    result.stream.on('close', () => {
        res.end();
    });
    result.stream.on('exit', () => {
        res.end();
    });
    result.stream.on('error', () => {
        res.end();
    });

    result.stream.pipe(res);
};

get.apiDoc = {
    summary: '録画 WebM ストリーム',
    tags: ['streams'],
    description: '録画 WebM ストリームを取得する',
    parameters: [
        { $ref: '#/components/parameters/PlaybackSessionId' },
        {
            $ref: '#/components/parameters/PathVideoFileId',
        },
        {
            $ref: '#/components/parameters/StreamPlayPosition',
        },
        {
            $ref: '#/components/parameters/StreamMode',
        },
        {
            $ref: '#/components/parameters/StreamProfile',
        },
        {
            $ref: '#/components/parameters/StreamAudioTrack',
        },
    ],
    responses: {
        200: {
            description: '録画 WebM ストリーム',
            content: {
                'video/webm': {},
            },
        },
        default: {
            description: '予期しないエラー',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/Error',
                    },
                },
            },
        },
    },
};
