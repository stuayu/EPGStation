import { Operation } from 'express-openapi';
import { beginPlaybackSession, failPlaybackSession } from '../../../../../api/stream/PlaybackSessionRequest';
import IStreamApiModel from '../../../../../api/stream/IStreamApiModel';
import container from '../../../../../ModelContainer';
import * as api from '../../../../api';

export const get: Operation = async (req, res) => {
    const streamApiModel = container.get<IStreamApiModel>('IStreamApiModel');

    const streamOption = api.parseStreamModeOrProfile(req, res);
    if (streamOption === null) {
        return;
    }

    const playbackSession = await beginPlaybackSession(req, res);
    if (playbackSession === null) return;

    try {
        const startInfo = await streamApiModel.startLiveHLSStream({
            playbackSession,
            channelId: api.parseRequestParamInt(req.params.channelId, 'channelId'),
            mode: streamOption.mode,
            profile: streamOption.profile,
            audioTrack: streamOption.audioTrack,
            disableLiveTimeshift: String(req.query.disableLiveTimeshift) === 'true',
        });
        api.responseJSON(res, 200, {
            streamId: startInfo.streamId,
            liveTimeshiftEnabled: startInfo.liveTimeshiftEnabled,
            playbackSessionId: playbackSession.playbackSessionId,
        });
    } catch (err: unknown) {
        failPlaybackSession(playbackSession);
        api.responseStreamStartError(res, err);
    }
};

get.apiDoc = {
    summary: 'ライブ HLS ストリーム',
    tags: ['streams'],
    description: 'ライブ HLS ストリームを開始する',
    parameters: [
        { $ref: '#/components/parameters/PlaybackSessionId' },
        {
            $ref: '#/components/parameters/PathChannelId',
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
        {
            name: 'disableLiveTimeshift',
            in: 'query',
            description: 'ライブシーク窓を公開できないクライアントは true を指定する',
            required: false,
            schema: { type: 'boolean', default: false },
        },
    ],
    responses: {
        200: {
            description: 'ライブ HLS ストリームを開始しました',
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
