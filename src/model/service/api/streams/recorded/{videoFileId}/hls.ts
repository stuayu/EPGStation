import { Operation } from 'express-openapi';
import { beginPlaybackSession, failPlaybackSession } from '../../../../../api/stream/PlaybackSessionRequest';
import IStreamApiModel from '../../../../../api/stream/IStreamApiModel';
import container from '../../../../../ModelContainer';
import * as api from '../../../../api';
import { normalizeStreamPlayPosition } from '../../../../../../util/StreamPlayPosition';

export const get: Operation = async (req, res) => {
    const streamApiModel = container.get<IStreamApiModel>('IStreamApiModel');

    const streamOption = api.parseStreamModeOrProfile(req, res);
    if (streamOption === null) {
        return;
    }

    const playbackSession = await beginPlaybackSession(req, res);
    if (playbackSession === null) return;

    try {
        const streamId = await streamApiModel.startRecordedHLSStream({
            playbackSession,
            videoFileId: api.parseRequestParamInt(req.params.videoFileId, 'videoFileId'),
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
    summary: '録画 HLS ストリーム',
    tags: ['streams'],
    description: '録画 HLS ストリームを開始する',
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
            description: '録画 HLS ストリームを開始しました',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/StartStreamInfo',
                    },
                },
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
