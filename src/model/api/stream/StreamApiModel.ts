import { inject, injectable, optional } from 'inversify';
import * as apid from '../../../../api';
import { isDurationUndefined } from '../../../util/ProgramDuration';
import { StreamContainer, StreamProfile } from '../../IConfigFile';
import IChannelDB from '../../db/IChannelDB';
import IProgramDB from '../../db/IProgramDB';
import IRecordedDB from '../../db/IRecordedDB';
import IVideoFileDB from '../../db/IVideoFileDB';
import { LiveHLSStreamModelProvider, LiveStreamModelProvider } from '../../service/stream/base/ILiveStreamBaseModel';
import {
    RecordedHLSStreamModelProvider,
    RecordedStreamModelProvider,
} from '../../service/stream/base/IRecordedStreamBaseModel';
import IStreamManageModel from '../../service/stream/manager/IStreamManageModel';
import IStreamProfileManageModel, { StreamProfileKind } from '../../stream/IStreamProfileManageModel';
import { normalizeStreamPlayPosition } from '../../../util/StreamPlayPosition';
import IApiUtil from '../IApiUtil';
import IPlayList from '../IPlayList';
import IStreamApiModel, { ExternalStreamOption, LiveHLSStartInfo, StreamResponse } from './IStreamApiModel';
import type { ExternalStreamSource, IExternalStreamSourceFactory } from '../../dlna/playback/IExternalStreamSource';
import IConfiguration from '../../IConfiguration';
import ISourceAnalyzer from '../../stream/capability/ISourceAnalyzer';
import IVideoUtil from '../video/IVideoUtil';
import IScheduleApiModel from '../schedule/IScheduleApiModel';
import { createOriginalMpeg2Command, isOriginalMpeg2Source } from '../../../util/OriginalMpeg2Util';
import {
    classifyOriginalHevcAudioLayout,
    createOriginalHevcHlsCommand,
    isOriginalHevcSource,
    ORIGINAL_HEVC_PROFILE_ID,
    resolveOriginalHevcInputMode,
} from '../../../util/OriginalHevcUtil';
import AudioTrackUtil from '../../service/stream/util/AudioTrackUtil';

interface RecordedStreamConfig {
    cmd: string;
    displayMode: number;
    container: StreamContainer;
}

// 旧形式 ?mode=N のみが指定された場合、そのまま stream.setOption() の第二引数 (表示用 mode) として利用する
// profile が指定された場合はプロファイルの並び順を表示用 mode として代用する
interface ResolvedStreamOption {
    profile: StreamProfile;
    displayMode: number;
}

@injectable()
export default class StreamApiModel implements IStreamApiModel {
    private liveStreamProvider: LiveStreamModelProvider;
    private liveHLSStreamProvider: LiveHLSStreamModelProvider;
    private recordedStreamProvider: RecordedStreamModelProvider;
    private recordedHLSStreamProvider: RecordedHLSStreamModelProvider;
    private streamManageModel: IStreamManageModel;
    private streamProfileManageModel: IStreamProfileManageModel;
    private programDB: IProgramDB;
    private videoFileDB: IVideoFileDB;
    private recordedDB: IRecordedDB;
    private channelDB: IChannelDB;
    private apiUtil: IApiUtil;
    private configuration?: IConfiguration;
    private sourceAnalyzer?: ISourceAnalyzer;
    private videoUtil?: IVideoUtil;

    constructor(
        @inject('LiveStreamModelProvider') liveStreamProvider: LiveStreamModelProvider,
        @inject('LiveHLSStreamModelProvider') liveHLSStreamProvider: LiveHLSStreamModelProvider,
        @inject('RecordedStreamModelProvider') recordedStreamProvider: RecordedStreamModelProvider,
        @inject('RecordedHLSStreamModelProvider') recordedHLSStreamProvider: RecordedHLSStreamModelProvider,
        @inject('IStreamManageModel') streamManageModel: IStreamManageModel,
        @inject('IStreamProfileManageModel') streamProfileManageModel: IStreamProfileManageModel,
        @inject('IProgramDB') programDB: IProgramDB,
        @inject('IVideoFileDB') videoFileDB: IVideoFileDB,
        @inject('IRecordedDB') recordedDB: IRecordedDB,
        @inject('IChannelDB') channelDB: IChannelDB,
        @inject('IApiUtil') apiUtil: IApiUtil,
        @inject('IConfiguration') @optional() configuration?: IConfiguration,
        @inject('ISourceAnalyzer') @optional() sourceAnalyzer?: ISourceAnalyzer,
        @inject('IVideoUtil') @optional() videoUtil?: IVideoUtil,
        @inject('IScheduleApiModel') @optional() private readonly scheduleApiModel?: IScheduleApiModel,
        @inject('IExternalStreamSourceFactory')
        @optional()
        private readonly externalSourceFactory?: IExternalStreamSourceFactory,
    ) {
        this.liveStreamProvider = liveStreamProvider;
        this.liveHLSStreamProvider = liveHLSStreamProvider;
        this.recordedStreamProvider = recordedStreamProvider;
        this.recordedHLSStreamProvider = recordedHLSStreamProvider;
        this.streamManageModel = streamManageModel;
        this.streamProfileManageModel = streamProfileManageModel;
        this.programDB = programDB;
        this.videoFileDB = videoFileDB;
        this.recordedDB = recordedDB;
        this.channelDB = channelDB;
        this.apiUtil = apiUtil;
        this.configuration = configuration;
        this.sourceAnalyzer = sourceAnalyzer;
        this.videoUtil = videoUtil;
    }

    /**
     * ライブ音声専用配信を開始する。
     * @param option: apid.LiveAudioStreamOption channelId / audioTrack / bitrate
     * @return Promise<StreamResponse> streamId と音声 ADTS の出力ストリーム
     */
    public async startLiveAacStream(option: apid.LiveAudioStreamOption): Promise<StreamResponse> {
        const stream = await this.liveStreamProvider();
        stream.setOption(
            {
                channelId: option.channelId,
                cmd: '%FFMPEG%',
                audioTrack: option.audioTrack,
                audioStreamCount: await this.getLiveAudioStreamCount(option.channelId),
                audioOnly: { bitrate: option.bitrate },
            },
            0,
        );
        const streamId = await this.streamManageModel.start(stream, option.playbackSession);
        return { streamId, stream: stream.getStream() };
    }

    /**
     * 録画音声専用配信を開始する。
     * @param option: apid.RecordedAudioStreamOption videoFileId / playPosition / audioTrack / bitrate
     * @return Promise<StreamResponse> streamId と音声 ADTS の出力ストリーム
     */
    public async startRecordedAacStream(option: apid.RecordedAudioStreamOption): Promise<StreamResponse> {
        const stream = await this.recordedStreamProvider();
        stream.setOption(
            {
                videoFileId: option.videoFileId,
                playPosition: normalizeStreamPlayPosition(option.playPosition),
                cmd: '%FFMPEG%',
                audioTrack: option.audioTrack,
                audioOnly: { bitrate: option.bitrate },
            },
            0,
        );
        const streamId = await this.streamManageModel.start(stream, option.playbackSession);
        return { streamId, stream: stream.getStream() };
    }

    /**
     * m2ts 形式の live streaming を開始する
     * @param option: apid.LiveStreamOption
     * @return Promise<StreamResponse>
     */
    public async startLiveM2TsStream(option: apid.LiveStreamOption): Promise<StreamResponse> {
        const resolved = this.resolveLiveProfile('m2ts', option);
        const audioStreamCount = await this.getLiveAudioStreamCount(option.channelId);

        // stream 生成
        const stream = await this.liveStreamProvider();
        stream.setOption(
            {
                channelId: option.channelId,
                cmd: resolved.profile.cmd,
                audioTrack: option.audioTrack,
                audioStreamCount,
                container: 'm2ts',
            },
            resolved.displayMode,
        );

        // manager に登録
        const streamId = await this.streamManageModel.start(stream, option.playbackSession);

        return {
            streamId: streamId,
            stream: stream.getStream(),
        };
    }

    /** MPEG-2 TS を再エンコードせず端末変換へ渡すライブ配信を開始する。 */
    public async startLiveOriginalMpeg2Stream(option: apid.LiveStreamOption): Promise<StreamResponse> {
        if (this.sourceAnalyzer !== undefined) {
            const source = await this.sourceAnalyzer.analyzeLiveChannel(option.channelId);
            if (isOriginalMpeg2Source(source) === false) throw new Error('OriginalMpeg2SourceIsUnsupported');
        }

        const stream = await this.liveStreamProvider();
        stream.setOption(
            {
                channelId: option.channelId,
                cmd: createOriginalMpeg2Command('live', this.configuration?.getConfig().tsreadex),
                container: 'm2ts',
                directMpeg2: true,
            },
            0,
        );
        const streamId = await this.streamManageModel.start(stream, option.playbackSession);
        return { streamId, stream: stream.getStream() };
    }

    /**
     * m2ts Low Latency (mpegts.js 用) 形式の live streaming を開始する
     * @param option: apid.LiveStreamOption
     * @return Promise<StreamResponse>
     */
    public async startLiveM2TsLLStream(option: apid.LiveStreamOption): Promise<StreamResponse> {
        const resolved = this.resolveLiveProfile('m2tsll', option);
        const audioStreamCount = await this.getLiveAudioStreamCount(option.channelId);

        // stream 生成
        const stream = await this.liveStreamProvider();
        stream.setOption(
            {
                channelId: option.channelId,
                cmd: resolved.profile.cmd,
                audioTrack: option.audioTrack,
                audioStreamCount,
                container: 'm2tsll',
            },
            resolved.displayMode,
        );

        // manager に登録
        const streamId = await this.streamManageModel.start(stream, option.playbackSession);

        return {
            streamId: streamId,
            stream: stream.getStream(),
        };
    }

    /**
     * webm 形式の live streaming を開始する
     * @param option: apid.LiveStreamOption
     * @return Promise<StreamResponse>
     */
    public async startLiveWebmStream(option: apid.LiveStreamOption): Promise<StreamResponse> {
        const resolved = this.resolveLiveProfile('webm', option);
        const audioStreamCount = await this.getLiveAudioStreamCount(option.channelId);

        // stream 生成
        const stream = await this.liveStreamProvider();
        stream.setOption(
            {
                channelId: option.channelId,
                cmd: resolved.profile.cmd,
                audioTrack: option.audioTrack,
                audioStreamCount,
                container: 'webm',
            },
            resolved.displayMode,
        );

        // manager に登録
        const streamId = await this.streamManageModel.start(stream, option.playbackSession);

        return {
            streamId: streamId,
            stream: stream.getStream(),
        };
    }

    /**
     * mp4 形式の live streaming を開始する
     * @param option: apid.LiveStreamOption
     * @return Promise<StreamResponse>
     */
    public async startMp4Stream(option: apid.LiveStreamOption): Promise<StreamResponse> {
        const resolved = this.resolveLiveProfile('mp4', option);
        const audioStreamCount = await this.getLiveAudioStreamCount(option.channelId);

        // stream 生成
        const stream = await this.liveStreamProvider();
        stream.setOption(
            {
                channelId: option.channelId,
                cmd: resolved.profile.cmd,
                audioTrack: option.audioTrack,
                audioStreamCount,
                container: 'mp4',
            },
            resolved.displayMode,
        );

        // manager に登録
        const streamId = await this.streamManageModel.start(stream, option.playbackSession);

        return {
            streamId: streamId,
            stream: stream.getStream(),
        };
    }

    /**
     * HLS 形式の live streaming を開始する
     * @param option: apid.LiveStreamOption
     * @return Promise<apid.StreamId>
     */
    public async startLiveHLSStream(option: apid.LiveStreamOption): Promise<LiveHLSStartInfo> {
        const resolved = this.resolveLiveProfile('hls', option);
        const audioStreamCount = await this.getLiveAudioStreamCount(option.channelId);

        // stream 生成
        const stream = await this.liveHLSStreamProvider();
        stream.setOption(
            {
                channelId: option.channelId,
                cmd: resolved.profile.cmd,
                audioTrack: option.audioTrack,
                audioStreamCount,
                container: 'hls',
                disableLiveTimeshift: option.disableLiveTimeshift,
            },
            resolved.displayMode,
        );

        // manager に登録
        const streamId = await this.streamManageModel.start(stream, option.playbackSession);
        return { streamId: streamId, liveTimeshiftEnabled: stream.isLiveTimeshiftEnabled() };
    }

    /**
     * ライブ配信の配信プリセットを解決する
     * option.profile (新形式 id) が指定されていればそれを使い、無ければ option.mode (旧形式 index) を解決する
     * @param container: StreamContainer
     * @param option: apid.LiveStreamOption
     * @return ResolvedStreamOption
     */
    private resolveLiveProfile(container: StreamContainer, option: apid.LiveStreamOption): ResolvedStreamOption {
        return this.resolveProfile('live', container, option);
    }

    /** 番組情報からライブ配信の実音声 ES 数を求める。取得失敗時は従来の判定へ戻す。 */
    private async getLiveAudioStreamCount(channelId: apid.ChannelId): Promise<number | undefined> {
        if (this.scheduleApiModel === undefined) return undefined;

        try {
            const tracks = await this.scheduleApiModel.getLiveAudioTracks(channelId);

            return AudioTrackUtil.getAudioStreamCount(tracks);
        } catch (_err: unknown) {
            return undefined;
        }
    }

    /**
     * option (mode / profile) から配信プリセットを解決する
     * profile が指定されていればそれを優先し、無ければ mode を旧形式 index として解決する
     * どちらも解決できない場合は例外を投げる
     * @param kind: StreamProfileKind
     * @param container: StreamContainer
     * @param option: { mode?: number; profile?: string }
     * @return ResolvedStreamOption
     */
    private resolveProfile(
        kind: StreamProfileKind,
        container: StreamContainer,
        option: { mode?: number; profile?: string },
    ): ResolvedStreamOption {
        let profile: StreamProfile | null = null;

        // 「おまかせ」(auto) は playback-options 上の仮想プロファイルで、配信プロファイルとしては存在しない。
        // クライアントは auto の modes から数値 mode も渡すので、auto は未指定として mode で引く
        // (auto を探すと必ず見つからず、全配信方式が ConfigIsUndefined の 500 になる)
        if (option.profile === 'auto' && typeof option.mode === 'number') {
            option = { ...option, profile: undefined };
        }

        if (typeof option.profile !== 'undefined') {
            const profiles =
                kind === 'live'
                    ? this.streamProfileManageModel.getLiveProfiles()
                    : this.streamProfileManageModel.getRecordedProfiles(kind === 'recordedTs' ? 'ts' : 'encoded');
            profile = profiles.find(item => item.id === option.profile && item.container === container) ?? null;
        } else if (typeof option.mode === 'number') {
            profile = this.streamProfileManageModel.resolveLegacyMode(kind, container, option.mode);
        }

        if (profile === null) {
            throw new Error('ConfigIsUndefined');
        }

        // 表示用 mode: クライアントが数値 mode を指定した場合はそのまま使用し、
        // profile 指定の場合はコンテナ内でのプロファイルの並び順を代用する
        const displayMode =
            typeof option.mode === 'number' ? option.mode : this.getProfileIndexInContainer(kind, container, profile);

        return {
            profile: profile,
            displayMode: displayMode,
        };
    }

    /**
     * 指定したプロファイルが同一 container 内で何番目か (旧形式 mode 相当) を返す
     * @param kind: StreamProfileKind
     * @param container: StreamContainer
     * @param profile: StreamProfile
     * @return number
     */
    private getProfileIndexInContainer(
        kind: StreamProfileKind,
        container: StreamContainer,
        profile: StreamProfile,
    ): number {
        const profiles = (
            kind === 'live'
                ? this.streamProfileManageModel.getLiveProfiles()
                : this.streamProfileManageModel.getRecordedProfiles(kind === 'recordedTs' ? 'ts' : 'encoded')
        ).filter(p => p.container === container);

        const index = profiles.findIndex(p => p.id === profile.id);

        return index === -1 ? 0 : index;
    }

    /**
     * WebM 形式の Recorded streaming を開始する
     * @param option: apid.LiveStreamOption
     * @return Promise<StreamResponse>
     */
    public async startRecordedWebMStream(option: apid.RecordedStreamOption): Promise<StreamResponse> {
        const resolved = await this.getRecordedVideoConfig('webm', option);

        // stream 生成
        const stream = await this.recordedStreamProvider();
        stream.setOption(
            {
                videoFileId: option.videoFileId,
                playPosition: normalizeStreamPlayPosition(option.playPosition),
                cmd: resolved.cmd,
                audioTrack: option.audioTrack,
            },
            resolved.displayMode,
        );

        // manager に登録
        const streamId = await this.streamManageModel.start(stream, option.playbackSession);

        return {
            streamId: streamId,
            stream: stream.getStream(),
        };
    }

    /**
     * WebM 形式の Recorded streaming を開始する
     * @param option: apid.LiveStreamOption
     * @return Promise<StreamResponse>
     */
    public async startRecordedMp4Stream(option: apid.RecordedStreamOption): Promise<StreamResponse> {
        const resolved = await this.getRecordedVideoConfig('mp4', option);

        // stream 生成
        const stream = await this.recordedStreamProvider();
        stream.setOption(
            {
                videoFileId: option.videoFileId,
                playPosition: normalizeStreamPlayPosition(option.playPosition),
                cmd: resolved.cmd,
                audioTrack: option.audioTrack,
            },
            resolved.displayMode,
        );

        // manager に登録
        const streamId = await this.streamManageModel.start(stream, option.playbackSession);

        return {
            streamId: streamId,
            stream: stream.getStream(),
        };
    }

    /**
     * m2ts Low Latency (mpegts.js 用) 形式の録画ストリーミングを開始する
     * @param option: apid.RecordedStreamOption
     * @return Promise<StreamResponse>
     */
    public async startRecordedM2TsLLStream(option: apid.RecordedStreamOption): Promise<StreamResponse> {
        const resolved = await this.getRecordedVideoConfig('m2tsll', option);
        const stream = await this.recordedStreamProvider();
        stream.setOption(
            {
                videoFileId: option.videoFileId,
                playPosition: normalizeStreamPlayPosition(option.playPosition),
                cmd: resolved.cmd,
                container: 'm2tsll',
                audioTrack: option.audioTrack,
            },
            resolved.displayMode,
        );
        const streamId = await this.streamManageModel.start(stream, option.playbackSession);

        return { streamId: streamId, stream: stream.getStream() };
    }

    /**
     * HLS 形式の Recorded streaming を開始する
     * @param option: apid.LiveStreamOption
     * @return Promise<apid.StreamId>
     */
    public async startRecordedHLSStream(option: apid.RecordedStreamOption): Promise<apid.StreamId> {
        const resolved = await this.getRecordedVideoConfig('hls', option);

        // stream 生成
        const stream = await this.recordedHLSStreamProvider();
        stream.setOption(
            {
                videoFileId: option.videoFileId,
                playPosition: normalizeStreamPlayPosition(option.playPosition),
                cmd: resolved.cmd,
                // encoded 扱いの TS (tsreplace 出力) の字幕 reader は container === 'hls' で起動する。
                // 省略すると視聴時だけ字幕が 1 件も出ない (オフライン保存は指定済みで出る)
                container: 'hls',
                audioTrack: option.audioTrack,
            },
            resolved.displayMode,
        );

        // manager に登録
        return await this.streamManageModel.start(stream, option.playbackSession);
    }

    /** オフライン保存用に録画 HLS の fMP4 レコードストリームを開始する */
    public async startRecordedOfflineHLSStream(option: apid.RecordedStreamOption): Promise<StreamResponse> {
        const resolved = await this.getRecordedVideoConfig('hls', option, true);
        if (resolved.container !== 'hls' || resolved.cmd.includes('%streamFileDir%'))
            throw new Error('OfflineHlsProfileRequired');
        const stream = await this.recordedHLSStreamProvider();
        stream.setOption(
            {
                videoFileId: option.videoFileId,
                playPosition: 0,
                cmd: resolved.cmd,
                container: 'hls',
                audioTrack: option.audioTrack,
                offline: true,
            },
            resolved.displayMode,
        );
        const streamId = await this.streamManageModel.start(stream, option.playbackSession);
        return { streamId, stream: stream.getStream() };
    }

    /**
     * 外部機器 (DLNA) の録画を、サーバーで圧縮して M2TS-LL で配信する。
     * @param option ExternalStreamOption
     * @return Promise<StreamResponse>
     */
    public async startExternalM2TsLLStream(option: ExternalStreamOption): Promise<StreamResponse> {
        const resolved = this.getExternalVideoConfig('m2tsll', option);
        const externalSource = await this.createExternalSource(option);
        const stream = await this.recordedStreamProvider();
        stream.setOption(
            {
                videoFileId: 0,
                playPosition: normalizeStreamPlayPosition(option.playPosition),
                cmd: resolved.cmd,
                container: 'm2tsll',
                audioTrack: option.audioTrack,
                externalSource,
            },
            resolved.displayMode,
        );
        const streamId = await this.streamManageModel.start(stream, option.playbackSession);

        return { streamId: streamId, stream: stream.getStream() };
    }

    /**
     * 外部機器 (DLNA) の録画を、サーバーで圧縮して HLS で配信する。
     * @param option ExternalStreamOption
     * @return Promise<apid.StreamId>
     */
    public async startExternalHLSStream(option: ExternalStreamOption): Promise<apid.StreamId> {
        const resolved = this.getExternalVideoConfig('hls', option);
        const externalSource = await this.createExternalSource(option);
        const stream = await this.recordedHLSStreamProvider();
        stream.setOption(
            {
                videoFileId: 0,
                playPosition: normalizeStreamPlayPosition(option.playPosition),
                cmd: resolved.cmd,
                container: 'hls',
                audioTrack: option.audioTrack,
                externalSource,
            },
            resolved.displayMode,
        );

        return await this.streamManageModel.start(stream, option.playbackSession);
    }

    private async createExternalSource(option: ExternalStreamOption): Promise<ExternalStreamSource> {
        if (this.externalSourceFactory === undefined) throw new Error('ExternalSourceUnavailable');

        return await this.externalSourceFactory.create(
            option.deviceId,
            option.itemId,
            option.resourceIndex,
            option.serviceId ?? null,
        );
    }

    /**
     * 外部録画の配信プリセットを解決する。入力は機器の MPEG-TS で、元 TS の録画 (recordedTs) と同じ設定を使う。
     */
    private getExternalVideoConfig(type: 'm2tsll' | 'hls', option: ExternalStreamOption): RecordedStreamConfig {
        const resolved = this.resolveProfile('recordedTs', type, option);
        if (typeof resolved.profile.cmd === 'undefined') {
            throw new Error('CmdIsUndefined');
        }
        // %streamFileDir% を使う従来の HLS (ディスク出力) は入力を標準入力で受けられるが、外部録画は in-memory 出力のみ対応する
        return { cmd: resolved.profile.cmd, displayMode: resolved.displayMode, container: resolved.profile.container };
    }

    /**
     * 録画済みビデオの配信プリセットを解決し stream コマンドを取り出す
     * ソースがエンコード済みか (recorded.encoded) 元 TS か (recorded.ts) で参照先を切り替える
     * @param type: 'webm' | 'mp4' | 'm2tsll' | 'hls'
     * @param option apid.RecordedStreamOption
     * @return Promise<RecordedStreamConfig>
     */
    private async getRecordedVideoConfig(
        type: 'webm' | 'mp4' | 'm2tsll' | 'hls',
        option: apid.RecordedStreamOption,
        offline = false,
    ): Promise<RecordedStreamConfig> {
        const isEncodedVideo = await this.isEncodedVideo(option.videoFileId);
        const kind: StreamProfileKind = isEncodedVideo === true ? 'recordedEncoded' : 'recordedTs';

        // tsreplace の HEVC TS は通常のエンコードプロファイルではなく、既存の
        // in-memory HLS パイプラインへ fMP4 として詰め替える。
        if (type === 'hls' && option.profile === ORIGINAL_HEVC_PROFILE_ID) {
            if (this.sourceAnalyzer === undefined) throw new Error('OriginalHevcSourceIsUnsupported');
            const source = await this.sourceAnalyzer.analyzeRecordedFile(option.videoFileId);
            if (isOriginalHevcSource(source) === false) throw new Error('OriginalHevcSourceIsUnsupported');

            const config = this.configuration?.getConfig();
            const audioLayout =
                isEncodedVideo === true ? await this.getOriginalHevcAudioLayout(option.videoFileId) : undefined;
            const inputMode = resolveOriginalHevcInputMode(
                isEncodedVideo,
                offline,
                audioLayout,
                typeof config?.tsreadex !== 'undefined',
            );

            return {
                cmd: createOriginalHevcHlsCommand(
                    inputMode === 'pipe' && typeof config?.tsreadex !== 'undefined',
                    inputMode,
                    audioLayout,
                    option.audioTrack,
                    config?.audioBoost,
                ),
                displayMode: typeof option.mode === 'number' ? option.mode : 0,
                container: 'hls',
            };
        }

        const resolved = this.resolveProfile(kind, type, option);

        if (typeof resolved.profile.cmd === 'undefined') {
            throw new Error('CmdIsUndefined');
        }

        return {
            cmd: resolved.profile.cmd,
            displayMode: resolved.displayMode,
            container: resolved.profile.container,
        };
    }

    /**
     * 指定された video file が エンコードされたものなのか返す
     * @param videoFileId: apid.VideoFileId
     * @return Promise<boolean>
     */
    private async isEncodedVideo(videoFileId: apid.VideoFileId): Promise<boolean> {
        const video = await this.videoFileDB.findId(videoFileId);
        if (video === null) {
            throw new Error('VideoFileIsNotFound');
        }

        return video.type === 'encoded';
    }

    /**
     * encoded HEVC TS の音声構成を既存の音声トラック API と同じ probe から解決する。
     * probe 失敗時は undefined を返し、従来の主音声 1 本へフォールバックする。
     * @param videoFileId: apid.VideoFileId
     * @return Promise<import('../../../util/OriginalHevcUtil').OriginalHevcAudioLayout | undefined>
     */
    private async getOriginalHevcAudioLayout(
        videoFileId: apid.VideoFileId,
    ): Promise<import('../../../util/OriginalHevcUtil').OriginalHevcAudioLayout | undefined> {
        if (this.videoUtil === undefined) return undefined;

        try {
            const filePath = await this.videoUtil.getFullFilePathFromId(videoFileId);
            if (filePath === null) return undefined;

            const layout = classifyOriginalHevcAudioLayout(await this.videoUtil.getAudioTracks(filePath));
            // 音声 ES が 2 本と判定されても、冒頭の PMT だけの結果のことがある。
            // ファイル全体で 2 本目が続かない録画は 1 本として扱う (途中から再生すると 2 本目が無く、切り替えても意味がない)
            if (layout === 'multi' && (await this.videoUtil.hasStableSecondAudioStream(filePath)) === false)
                return 'single';

            return layout;
        } catch (_err) {
            return undefined;
        }
    }

    /**
     * 指定した m2ts 形式のライブストリーミングの m3u8 形式のプレイリスト文字列を取得する
     * @param host: string host
     * @param isSecure boolean https 通信か
     * @param option: apid.LiveStreamOption
     * @return Promise<IPlayList | null>
     */
    public async getLiveM2TsStreamM3u8(
        host: string,
        isSecure: boolean,
        option: apid.LiveStreamOption,
    ): Promise<IPlayList | null> {
        const channel = await this.channelDB.findId(option.channelId);
        if (channel === null) {
            return null;
        }

        const query =
            typeof option.profile !== 'undefined'
                ? `profile=${encodeURIComponent(option.profile)}`
                : `mode=${option.mode}`;

        return {
            name: encodeURIComponent(channel.name + '.m3u8'),
            playList: this.apiUtil.createM3U8PlayListStr({
                host: host,
                isSecure: isSecure,
                name: channel.name,
                duration: 0,
                baseUrl: `/api/streams/live/${option.channelId.toString(10)}/m2ts?${query}`,
            }),
        };
    }

    /**
     * 指定した stream id のストリームを停止
     * @param streamId: apid.StreamId
     * @param isForce?: boolean 強制的に停止させるか
     * @return Promise<void>
     */
    public async stop(
        streamId: apid.StreamId,
        isForce: boolean = false,
        reason?: 'client-close' | 'keep-timeout' | 'encoder-exit' | 'upstream-end' | 'manual',
    ): Promise<void> {
        await this.streamManageModel.stop(streamId, isForce, reason);
    }

    /**
     * すべてのストリームを停止
     * @return Promise<void>
     */
    public async stopAll(): Promise<void> {
        await this.streamManageModel.stopAll();
    }

    /**
     * 指定したストリームを停止しないように停止タイマー情報を更新させる
     * @param streamId: apid.StreamId
     */
    public keep(streamId: apid.StreamId): void {
        this.streamManageModel.keep(streamId);
    }

    /**
     * ストリーム情報を返す
     * @param isHalfWidth: boolean 半角文字で取得するか true なら半角文字
     * @return apid.StreamInfo
     */
    public async getStreamInfos(isHalfWidth: boolean): Promise<apid.StreamInfo> {
        const infos = this.streamManageModel.getStreamInfos();

        const items: (apid.LiveStreamInfoItem | apid.VideoFileStreamInfoItem)[] = [];
        const now = new Date().getTime();
        for (const info of infos) {
            if (info.info.type === 'LiveStream' || info.info.type === 'LiveHLS') {
                // ライブストリーミング
                const item: apid.LiveStreamInfoItem = {
                    streamId: info.streamId,
                    type: info.info.type,
                    mode: info.info.mode,
                    isEnable: info.info.isEnable,
                    channelId: info.info.channelId,
                    name: '',
                    startAt: 0,
                    endAt: 0,
                };
                const program = await this.programDB.findChannelIdAndTime(info.info.channelId, now);
                if (program !== null) {
                    item.name = isHalfWidth === true ? program.halfWidthName : program.name;
                    item.startAt = program.startAt;
                    item.endAt = program.endAt;
                    // 放送時間未定の番組は endAt が暫定値なので、その旨をクライアントへ伝える
                    item.isDurationUndefined = isDurationUndefined(program.duration);
                    if (program.description !== null && program.halfWidthDescription !== null) {
                        item.description = isHalfWidth === true ? program.halfWidthDescription : program.description;
                    }
                    if (program.extended !== null && program.halfWidthExtended !== null) {
                        item.extended = isHalfWidth === true ? program.halfWidthExtended : program.extended;
                    }
                    if (program.rawExtended !== null && program.rawHalfWidthExtended !== null) {
                        item.rawExtended =
                            isHalfWidth === true
                                ? JSON.parse(program.rawHalfWidthExtended)
                                : JSON.parse(program.rawExtended);
                    }
                }

                // 実況コメントの遅延補正用。TDT / TOT をまだ受信していない場合は付けない
                if (typeof info.info.broadcastTime !== 'undefined') {
                    item.broadcastTime = info.info.broadcastTime;
                }

                items.push(item);
            } else if (info.info.type === 'RecordedStream' || info.info.type === 'RecordedHLS') {
                // ビデオストリーミング
                const item: apid.VideoFileStreamInfoItem = {
                    streamId: info.streamId,
                    type: info.info.type,
                    mode: info.info.mode,
                    isEnable: info.info.isEnable,
                    channelId: 0,
                    name: '',
                    startAt: 0,
                    endAt: 0,
                    videoFileId: info.info.videoFileId,
                    recordedId: 0,
                };

                if (info.info.videoFileId === 0) item.name = '外部機器の録画';
                const videoFile = await this.videoFileDB.findId(info.info.videoFileId);
                if (videoFile !== null) {
                    item.recordedId = videoFile.recordedId;
                    const recorded = await this.recordedDB.findId(videoFile.recordedId);
                    if (recorded !== null) {
                        item.channelId = recorded.channelId;
                        item.name = recorded.name;
                        item.startAt = recorded.startAt;
                        item.endAt = recorded.endAt;
                        if (recorded.description !== null && recorded.halfWidthDescription !== null) {
                            item.description =
                                isHalfWidth === true ? recorded.halfWidthDescription : recorded.description;
                        }
                        if (recorded.extended !== null && recorded.halfWidthExtended !== null) {
                            item.extended = isHalfWidth === true ? recorded.halfWidthExtended : recorded.extended;
                        }
                        if (recorded.rawExtended !== null && recorded.rawHalfWidthExtended !== null) {
                            item.rawExtended =
                                isHalfWidth === true
                                    ? JSON.parse(recorded.rawHalfWidthExtended)
                                    : JSON.parse(recorded.rawExtended);
                        }
                    }
                }

                items.push(item);
            } else {
                throw new Error('StreamInfoTypeError');
            }
        }

        return {
            items: items,
        };
    }
}
