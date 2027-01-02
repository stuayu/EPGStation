<template>
    <div ref="container" class="dplayer-wrap"></div>
</template>

<script lang="ts">
import BaseVideo from '@/components/video/BaseVideo';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import { createAutoLiveBufferState, getHlsTimeshiftBufferConfig, getHlsSafeLiveLatencyConfig, HlsLivePlaylistDetails, transitionAutoLiveBufferState } from '@/util/LiveBufferProfileUtil';
import { SelectablePlaybackContainer } from '../../../../src/util/PlaybackQualityOptionUtil';
import container from '@/model/ModelContainer';
import IChannelsApiModel from '@/model/api/channels/IChannelsApiModel';
import ISocketIOModel from '@/model/socketio/ISocketIOModel';
import ILiveHLSVideoState from '@/model/state/onair/ILiveHLSVideoState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import DPlayerUtil from '@/util/DPlayerUtil';
import HlsAudioTrackUtil from '@/util/HlsAudioTrackUtil';
import StreamQualityUtil from '@/util/StreamQualityUtil';
import {
    getLiveSeekableWindow,
    getLiveTimeshiftPercent,
    isLiveTimeshiftEnabled,
    resolveLiveHlsUiMode,
    resolveLiveTimeshiftPosition,
    rewindLiveTimeshift,
} from '@/util/LiveTimeshiftUtil';
import UaUtil from '@/util/UaUtil';
import { DPlayerType } from 'dplayer';
import { Component, Prop, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';
import ProgramAudioTrackUtil from '../../../../src/util/ProgramAudioTrackUtil';
import { decideAudioTrackSwitch, needsAudioTrackReapplyAfterReconnect, resolveAppliedAudioTrack, resolveStreamAudioTrackSpecifier } from '../../../../src/util/AudioTrackSwitchDecision';

@Component({})
class LiveHLSVideo extends BaseVideo {
    // キャプチャのファイル名に使う番組名 (BaseVideo で宣言し、@Prop はここで付ける)
    @Prop({ default: '' })
    public programName!: string;

    @Prop({ required: true })
    public channelId!: apid.ChannelId;

    @Prop({ required: true })
    public mode!: number;

    @Prop({ default: null })
    public jikkyoChannelId!: string | null;

    @Prop({ default: () => [] })
    public playbackProfiles!: apid.PlaybackProfile[];

    @Prop({ default: () => [] })
    public selectablePlaybackContainers!: SelectablePlaybackContainer[];

    /**
     * ニコニコ実況の実況チャンネル ID を返す
     */
    protected getJikkyoChannelId(): string | null {
        return this.jikkyoChannelId;
    }

    protected isJikkyoCommentPostAvailable(): boolean {
        return true;
    }

    /**
     * 視聴中の放送局 id を返す
     * 実況コメントの遅延補正で、配信中の映像の放送時刻を引くのに使う
     */
    protected getChannelId(): apid.ChannelId | null {
        return this.channelId;
    }

    /**
     * データ放送 (BML) の接続パラメータ
     */
    public getDataBroadcastingParam() {
        return { type: 'epgStationLive' as const, channelId: this.channelId };
    }

    private videoState: ILiveHLSVideoState = container.get<ILiveHLSVideoState>('ILiveHLSVideoState');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    private checkEnabledTimerId: ReturnType<typeof setTimeout> | undefined;
    private qualityNames: string[] = []; // config の hls 視聴設定名一覧
    private currentMode: number = 0; // 再生中の視聴設定 (画質切替で更新される)
    private currentAudioTrack: apid.AudioTrackSpecifier = 'main'; // 再生中の音声トラック
    private channelsApiModel: IChannelsApiModel = container.get<IChannelsApiModel>('IChannelsApiModel');
    private socketIoModel: ISocketIOModel = container.get<ISocketIOModel>('ISocketIOModel');
    private audioTracks: apid.VideoAudioTrack[] = []; // 放送中番組から取得した音声トラック一覧
    private audioTracksKnown = false;
    private audioTrackUpdateGeneration = 0;
    private audioInfoRetryTimer: ReturnType<typeof setTimeout> | undefined;
    private hasLivePlayed = false;
    private latencyPlugins = new WeakSet<object>();
    private autoBufferState = createAutoLiveBufferState(Date.now());
    private autoBufferTimer: ReturnType<typeof setInterval> | undefined;
    private liveStartGeneration = 0;
    private lifetime = new AbortController();
    private enabledWait: AbortController | null = null;
    private pendingAudioTrack: apid.AudioTrackSpecifier | null = null; // 切り替え中の目標音声
    private sourceStoppedForSwitch = false; // 音声切替のため表示中の配信を先に止めたか
    private liveTimeshiftEnabled = false;
    private liveTimeshiftInput: HTMLInputElement | null = null;
    private liveTimeshiftRewindButton: HTMLButtonElement | null = null;
    private liveTimeshiftVideo: HTMLVideoElement | null = null;
    private liveTimeshiftSeeking = false;
    private liveTimeshiftTimerId: ReturnType<typeof setInterval> | undefined;

    private updateLiveTimeshiftControls(): void {
        const input = this.liveTimeshiftInput;
        const video = this.liveTimeshiftVideo;
        if (input === null || video === null) return;

        const window = getLiveSeekableWindow(video.seekable);
        input.disabled = window === null;
        if (this.liveTimeshiftRewindButton !== null) this.liveTimeshiftRewindButton.disabled = window === null;
        if (window !== null && this.liveTimeshiftSeeking === false) {
            input.value = Math.round(getLiveTimeshiftPercent(video.currentTime, window) * 1000).toString(10);
        }
    }

    private getLiveBufferConfig(targetDuration = 3) {
        const profile = container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue().liveBufferProfile;
        return getHlsTimeshiftBufferConfig(profile, this.autoBufferState.level, this.liveTimeshiftEnabled, targetDuration);
    }

    protected onWaiting(): void {
        if (this.hasLivePlayed && container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue().liveBufferProfile === 'auto') {
            this.updateAutoBuffer('waiting');
        }
        super.onWaiting();
    }

    protected onPlaying(): void {
        this.hasLivePlayed = true;
        super.onPlaying();
    }

    private updateAutoBuffer(event: 'waiting' | 'tick' | 'inactive'): void {
        const previousLevel = this.autoBufferState.level;
        this.autoBufferState = transitionAutoLiveBufferState(this.autoBufferState, event, Date.now());
        if (previousLevel === this.autoBufferState.level) return;
        if (container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue().liveBufferProfile !== 'auto') return;
        const config = this.getLiveBufferConfig();
        const dp = this.dp as any;
        if (dp === null) return;
        dp.options.pluginOptions.hls = config;
        const hls = dp.plugins?.hls;
        if (hls) this.applyHlsLatency(hls);
    }

    private applyHlsLatency(
        hls: any,
        details: HlsLivePlaylistDetails = hls.latestLevelDetails ?? {},
    ): void {
        const config = getHlsSafeLiveLatencyConfig(this.getLiveBufferConfig(details.targetduration), details);
        hls.config.liveMaxLatencyDuration = config.liveMaxLatencyDuration;
        hls.config.initialLiveManifestSize = config.initialLiveManifestSize;
        // 公開 setter は stallCount もリセットする。配信・プレイヤーを作り直さない。
        if (hls.config.liveSyncDuration !== config.liveSyncDuration) hls.targetLatency = config.liveSyncDuration;
    }

    private bindHlsLatency(): void {
        const dp = this.dp as any;
        const hls = dp?.plugins?.hls;
        if (!hls?.on || this.latencyPlugins.has(hls)) return;
        this.latencyPlugins.add(hls);
        hls.on('hlsLevelUpdated', (_event: string, data: { details?: HlsLivePlaylistDetails }) => {
            if (this.dp === dp && dp.plugins?.hls === hls) this.applyHlsLatency(hls, data.details ?? {});
        });
    }

    private startAutoBufferTimer(): void {
        this.autoBufferTimer = setInterval(() => {
            const video = this.dp?.video;
            const event = video && !video.paused && video.readyState >= 3 ? 'tick' : 'inactive';
            this.updateAutoBuffer(event);
        }, 10000);
    }

    public async mounted(): Promise<void> {
        this.startAutoBufferTimer();
        this.containerElement = this.$refs.container as HTMLElement;
        this.socketIoModel.onUpdateOnAirProgram(this.onUpdateOnAirProgram);

        this.qualityNames = StreamQualityUtil.getLiveModeNames('hls');
        this.currentMode = StreamQualityUtil.normalizeMode(this.qualityNames, this.mode);

        this.videoState.setOnStreamLost(() => {
            if (!this.lifetime.signal.aborted) this.$emit('streamLost');
        });
        // 音声情報の応答を無期限に待たず、取得できなければ既定音声で開始する。
        const generation = ++this.audioTrackUpdateGeneration;
        const startGeneration = this.liveStartGeneration;
        // 主音声は情報取得前でも all で安全に開始できる。番組音声情報を起動の直列待ちにしない。
        const starting = Promise.resolve().then(async () => {
            if (!this.lifetime.signal.aborted && startGeneration === this.liveStartGeneration) await this.retryLiveStart();
        });
        const controller = new AbortController();
        const abort = () => controller.abort();
        this.lifetime.signal.addEventListener('abort', abort, { once: true });
        const timeout = setTimeout(abort, LiveHLSVideo.AUDIO_INFO_TIMEOUT_MS);
        try {
            const info = await Promise.race([
                this.channelsApiModel.getLiveAudioTrackInfo(this.channelId, controller.signal),
                new Promise<never>((_, reject) => controller.signal.addEventListener('abort', () => reject(new Error('AudioInfoCancelled')), { once: true })),
            ]);
            if (!this.lifetime.signal.aborted && generation === this.audioTrackUpdateGeneration) {
                this.audioTracks = info.tracks;
                this.audioTracksKnown = info.known !== false;
                if (this.dp !== null) this.setupLiveAudioTrackSwitch();
            }
        } catch (err) {
            if (!controller.signal.aborted) console.error(err);
        } finally {
            clearTimeout(timeout);
            this.lifetime.signal.removeEventListener('abort', abort);
        }
        await starting;
    }

    /** プレイヤー生成前の開始失敗も親の再試行ループへ通知する。 */
    public async retryLiveStart(): Promise<void> {
        if (this.lifetime.signal.aborted) return;
        const generation = ++this.liveStartGeneration;
        let streamId: apid.StreamId | null = null;
        try {
            streamId = await this.videoState.start(this.channelId, this.currentMode, this.resolveStreamAudioTrack(this.pendingAudioTrack ?? this.currentAudioTrack));
            if (this.lifetime.signal.aborted || generation !== this.liveStartGeneration) throw new Error('LiveHLSStartSuperseded');
            this.liveTimeshiftEnabled = isLiveTimeshiftEnabled(this.videoState.isTimeshiftEnabled());
            await this.waitForEnabled(streamId);
            if (this.lifetime.signal.aborted || generation !== this.liveStartGeneration) throw new Error('LiveHLSStartSuperseded');
            if (this.videoState.getStreamId() !== streamId) throw new Error('StreamIdIsNull');
            this.commitPendingAudioTrack();
            if (this.liveTimeshiftEnabled) this.currentAudioTrack = 'main';
            this.initVideoSetting();
            void this.videoState.stopPreviousStream().catch(err => console.error(err));
        } catch (err) {
            if (streamId !== null) void this.videoState.stopStream(streamId).catch(cleanupErr => console.error(cleanupErr));
            if (this.lifetime.signal.aborted || generation !== this.liveStartGeneration) return;
            console.error(err);
            this.$emit('error', err);
        }
    }

    public invalidateLiveStart(): void {
        this.liveStartGeneration++;
        this.enabledWait?.abort();
        this.videoState.invalidatePendingStart();
    }

    public cancelQualitySwitch(id: number, preserveSettings = false): boolean {
        if (this.getActiveQualitySwitchId() === id) {
            this.invalidateLiveStart();
            void this.videoState.stopCandidateStream().catch(err => console.error(err));
        }
        return super.cancelQualitySwitch(id, preserveSettings);
    }

    public async beforeUnmount(): Promise<void> {
        this.lifetime.abort();
        this.audioTrackUpdateGeneration++;
        clearTimeout(this.audioInfoRetryTimer);
        this.videoState.setOnStreamLost(null);
        this.invalidateLiveStart();
        this.removeLiveTimeshiftControls();
        clearInterval(this.autoBufferTimer);
        this.socketIoModel.offUpdateOnAirProgram(this.onUpdateOnAirProgram);
        clearInterval(this.checkEnabledTimerId);

        super.beforeUnmount();

        await this.videoState.stop().catch(err => {
            this.snackbarState.open({
                color: 'error',
                text: 'ストリーム停止に失敗',
            });
        });
    }

    /**
     * EIT[p/f] の番組切替を受け、新番組の音声トラック一覧を反映する。
     * 副音声が無い番組へ切り替わった場合は主音声へ戻して配信を再生成する。
     * @param payload: { channelIds: number[] }
     * @return Promise<void>
     */
    public async onUpdateOnAirProgram(payload: { channelIds: number[] }, isRetry = false): Promise<void> {
        if (payload.channelIds.includes(this.channelId) === false) return;
        clearTimeout(this.audioInfoRetryTimer);

        const generation = ++this.audioTrackUpdateGeneration;
        try {
            const info = await this.channelsApiModel.getLiveAudioTrackInfo(this.channelId, this.lifetime.signal);
            if (this.lifetime.signal.aborted || generation !== this.audioTrackUpdateGeneration) return;
            if (info.known === false) {
                if (!isRetry) this.audioInfoRetryTimer = setTimeout(() => void this.onUpdateOnAirProgram(payload, true), LiveHLSVideo.AUDIO_INFO_RETRY_MS);
                return;
            }
            const tracks = info.tracks;

            const previous = this.pendingAudioTrack ?? this.currentAudioTrack;
            this.audioTracks = tracks;
            this.audioTracksKnown = true;
            if (this.liveTimeshiftEnabled === true) {
                this.currentAudioTrack = 'main';
                return;
            }
            const next = ProgramAudioTrackUtil.resolveCurrentTrack(tracks, previous);
            if (next !== previous && this.dp !== null) await this.switchLiveAudioTrack(next);
            if (!this.lifetime.signal.aborted && generation === this.audioTrackUpdateGeneration) this.setupLiveAudioTrackSwitch();
        } catch (err) {
            console.error(err);
        }
    }

    /**
     * video 再生初期設定
     */
    protected initVideoSetting(autoStart = true): void {
        this.hasLivePlayed = false;
        this.sourceStoppedForSwitch = false;
        if (this.containerElement === null) {
            return;
        }

        const streamId = this.videoState.getStreamId();
        if (streamId === null) {
            this.snackbarState.open({
                color: 'error',
                text: 'ストリーム id 取得に失敗',
            });
            throw new Error('StreamIdIsNull');
        }

        DPlayerUtil.setupGlobals();

        const videoSrc = `./streamfiles/stream${streamId}.m3u8`;
        // Safari も含めて 'hls' を指定する。
        // Safari では DPlayerUtil.setupGlobals() が window.Hls.isSupported() を false にしているため、
        // DPlayer は hls.js / MSE を経由せず標準 video 要素へ直接渡すネイティブ HLS 再生を選ぶ。
        // type に 'normal' を渡すと DPlayer が ARIB 字幕 (aribb24.js) を初期化しないため使わない。
        const videoType = 'hls';

        // プレイヤー上から画質 (エンコード設定) を切り替えられるよう
        // config の hls 設定一覧から DPlayer の quality リストを生成する
        const qualities = StreamQualityUtil.createQualityList(this.qualityNames, videoSrc, videoType);

        const options: DPlayerType.Options = {
            container: this.containerElement,
            // Safari では非同期初期化後の音声付き自動再生がポリシーにより停止される。
            // 再生ボタンの明示的な操作でのみ再生を開始する。
            autoplay: autoStart && UaUtil.isSafari() === false,
            live: true,
            hotkey: true,
            video:
                qualities.length > 0
                    ? ({
                          quality: qualities,
                          defaultQuality: this.currentMode,
                      } as DPlayerType.Options['video'])
                    : {
                          url: videoSrc,
                          type: videoType,
                      },
            // Plugin は視聴セッション中に維持し、ディスク保持窓の間だけコントロールを隠す。
            // 品質切替で容量判定が変わっても、標準窓へ戻れば字幕を再び使える。
            subtitle: {
                type: 'aribb24',
            },
            pluginOptions: {
                // hls.js 使用時 (Safari 以外) の低遅延・バッファチューニング
                // サーバーは LL-HLS (#EXT-X-PART / ブロッキングプレイリスト要求) で配信する。
                // パート長 = config.yml の cmd の -g (GOP) で決まる (既定 15 フレーム ≒ 0.5 秒) で、
                // パートを1秒以上まとめてセグメントを確定する
                //
                // lowLatencyMode を有効にすると hls.js は #EXT-X-PART を読んでパート単位で取得し、
                // _HLS_msn / _HLS_part 付きのブロッキング要求でプレイリストを更新する。
                // 同時に LatencyController が有効になり、ライブエッジとの乖離が 50ms を超えると
                // playbackRate を書き換えて追いつき再生を試みる。この判定は非常に高頻度
                // (timeupdate は数百ms〜毎フレーム相当で発火) なため、配信ジッタだけで常時発火して
                // 再生速度の微振動 = 「ずっとかくつく」症状になることがある。
                // maxLiveSyncPlaybackRate: 1 で速度書き換えだけを止め、パート取得の利点は残す
                hls: this.getLiveBufferConfig() as any,
                aribb24: DPlayerUtil.createAribb24Options(),
            },
        };

        this.createPlayer(options);
        this.bindHlsLatency();
        const backendPlayer = this.dp as any;
        if (typeof backendPlayer?.initMSE === 'function') {
            const initMSE = backendPlayer.initMSE.bind(backendPlayer);
            backendPlayer.initMSE = (...args: any[]): void => {
                initMSE(...args);
                if (this.dp === backendPlayer) this.bindHlsLatency();
            };
        }
        this.attachLiveTimeshiftControls();
        this.setPlaybackProfiles(this.playbackProfiles, 'hls', undefined, undefined, undefined, this.currentMode);
        this.setupLiveAudioTrackSwitch();

        // 画質切替時はサーバー側のストリームを作り直してから url を差し替える
        this.setupQualitySwitch({
            container: 'hls',
            resolveUrl: mode => this.restartStream(mode),
            onSwitched: mode => {
                if (this.dp !== null) (this.dp as any).options.pluginOptions.hls = this.getLiveBufferConfig();
                this.currentMode = mode;
            },
            onPlaybackReady: () => {
                this.liveTimeshiftEnabled = isLiveTimeshiftEnabled(this.videoState.isTimeshiftEnabled());
                this.attachLiveTimeshiftControls();
                this.setupLiveAudioTrackSwitch();
                void this.reapplyEmbeddedAudioTrack();
                void this.videoState.stopPreviousStream().catch(err => console.error(err));
            },
        });

        if (this.dp !== null) {
            const dp = this.dp as any;
            this.setInlinePlaybackAttributes(dp.video);

            // 画質切替では video 要素が作り直され、その直後に再生が開始される。
            // 再生前に属性を設定する必要があるため initVideo をラップする
            const originalInitVideo = dp.initVideo.bind(dp);
            dp.initVideo = (video: HTMLVideoElement, type: string): void => {
                this.hasLivePlayed = false;
                this.setInlinePlaybackAttributes(video);
                originalInitVideo(video, type);
            };
        }
    }

    /**
     * Safari のネイティブ HLS 再生ではインライン再生属性を明示する
     * autoplay を無効にしてから設定しているため、ユーザー操作による再生に引き継がれる
     * @param video: HTMLVideoElement
     */
    private setInlinePlaybackAttributes(video: HTMLVideoElement): void {
        if (UaUtil.isSafari() === false) {
            return;
        }

        video.playsInline = true;
        video.setAttribute('playsinline', '');
        video.setAttribute('webkit-playsinline', '');
    }

    /**
     * ディスク保持窓が実際に有効なセッションだけ、HLS の seekable 範囲へ合わせたバーと 30 秒戻る操作を出す。
     * DPlayer の通常のライブ UI と LIVE 同期は残し、0 設定や空き不足のフォールバック時は DOM を追加しない。
     */
    private attachLiveTimeshiftControls(): void {
        this.removeLiveTimeshiftControls();
        const dp = this.dp;
        if (resolveLiveHlsUiMode(this.liveTimeshiftEnabled).timeshiftControls === false || dp === null) return;

        const controller = dp.container.querySelector<HTMLElement>('.dplayer-controller');
        const iconsLeft = dp.container.querySelector<HTMLElement>('.dplayer-icons-left');
        const barWrap = dp.container.querySelector<HTMLElement>('.dplayer-bar-wrap');
        if (controller === null || iconsLeft === null || barWrap === null) return;

        const input = document.createElement('input');
        input.className = 'dplayer-live-timeshift-range';
        input.type = 'range';
        input.min = '0';
        input.max = '1000';
        input.step = '1';
        input.value = '1000';
        input.disabled = true;
        input.setAttribute('aria-label', 'ライブ保持窓の再生位置');
        input.title = '保持窓内をシーク';
        input.addEventListener('input', () => {
            this.liveTimeshiftSeeking = true;
        });
        input.addEventListener('change', () => {
            const window = getLiveSeekableWindow(dp.video.seekable);
            if (window !== null) dp.video.currentTime = resolveLiveTimeshiftPosition(Number(input.value) / 1000, window);
            this.liveTimeshiftSeeking = false;
            this.updateLiveTimeshiftControls();
        });
        input.addEventListener('blur', () => {
            this.liveTimeshiftSeeking = false;
            this.updateLiveTimeshiftControls();
        });
        controller.insertBefore(input, barWrap);

        const rewindButton = document.createElement('button');
        rewindButton.type = 'button';
        rewindButton.className = 'dplayer-icon dplayer-live-rewind-button';
        rewindButton.textContent = '−30';
        rewindButton.setAttribute('aria-label', '30 秒戻る');
        rewindButton.title = '30 秒戻る';
        rewindButton.addEventListener('click', () => {
            const window = getLiveSeekableWindow(dp.video.seekable);
            if (window === null) return;
            dp.video.currentTime = rewindLiveTimeshift(dp.video.currentTime, window);
        });
        const syncButton = iconsLeft.querySelector<HTMLElement>('.dplayer-live-badge');
        iconsLeft.insertBefore(rewindButton, syncButton);

        this.liveTimeshiftInput = input;
        this.liveTimeshiftRewindButton = rewindButton;
        this.liveTimeshiftVideo = dp.video;
        dp.container.classList.add('dplayer-live-timeshift-enabled');
        this.liveTimeshiftTimerId = setInterval(() => this.updateLiveTimeshiftControls(), 500);
        this.updateLiveTimeshiftControls();
    }

    /** DPlayer の品質切替・終了時に seekable observer と追加 DOM を回収する。 */
    private removeLiveTimeshiftControls(): void {
        if (this.liveTimeshiftTimerId !== undefined) {
            clearInterval(this.liveTimeshiftTimerId);
            this.liveTimeshiftTimerId = undefined;
        }
        this.liveTimeshiftInput?.remove();
        this.liveTimeshiftRewindButton?.remove();
        this.dp?.container.classList.remove('dplayer-live-timeshift-enabled');
        this.liveTimeshiftInput = null;
        this.liveTimeshiftRewindButton = null;
        this.liveTimeshiftVideo = null;
        this.liveTimeshiftSeeking = false;
    }

    /**
     * 指定した mode でサーバー側の HLS ストリームを作り直し、新しい m3u8 の url を返す
     * @param mode: number
     * @return Promise<string> m3u8 の url
     */
    private async restartStream(mode: number): Promise<string> {
        // 進行中の音声切替は取り消し、選ばれた音声はこの作り直しへ引き継ぐ
        const generation = ++this.liveStartGeneration;
        let started: apid.StreamId | null = null;
        try {
            started = await this.videoState.start(this.channelId, mode, this.resolveStreamAudioTrack(this.pendingAudioTrack ?? this.currentAudioTrack));
            this.liveTimeshiftEnabled = isLiveTimeshiftEnabled(this.videoState.isTimeshiftEnabled());
            if (this.liveTimeshiftEnabled === true) this.currentAudioTrack = 'main';
            await this.waitForEnabled(started);
            if (this.lifetime.signal.aborted || generation !== this.liveStartGeneration) throw new Error('LiveHLSStartSuperseded');
            this.commitPendingAudioTrack();
        } catch (err) {
            // 切替前のストリームは再生継続用に残し、新しく作ったストリームだけ回収する。
            if (started !== null) void this.videoState.stopStream(started).catch(cleanupErr => console.error(cleanupErr));
            if (!this.lifetime.signal.aborted && generation === this.liveStartGeneration) {
                this.liveTimeshiftEnabled = isLiveTimeshiftEnabled(this.videoState.isTimeshiftEnabled());
                this.attachLiveTimeshiftControls();
                // 旧配信が残る場合は目標音声を捨てる (残すと同じ音声を選び直せない)
                if (this.videoState.getStreamId() !== null) this.pendingAudioTrack = null;
                this.setupLiveAudioTrackSwitch();
                // 切替中に表示中の配信も失効していた場合は、戻り先がないので再接続する
                if (this.videoState.getStreamId() === null) {
                    setTimeout(() => {
                        if (!this.lifetime.signal.aborted) this.$emit('streamLost');
                    }, 0);
                }
            }
            throw err;
        }

        const streamId = this.videoState.getStreamId();
        if (streamId === null) {
            throw new Error('StreamIdIsNull');
        }

        return `./streamfiles/stream${streamId}.m3u8`;
    }

    /**
     * DPlayer の設定 > 音声パネルへ主音声・副音声の切替を組み込む
     *
     * ライブは録画のように ffprobe をかけられないため、放送中番組の音声 ES 情報
     * (`GET /api/channels/{channelId}/audio-tracks`) から一覧を作る。
     * 番組情報が取れない放送局のために、空だった場合は主音声・副音声の 2 択へ落とす
     * (ステレオ放送で副音声を選んでも右チャンネルが両耳に出るだけで再生は続く)
     *
     * **embeddedAudioSwitch.hls が true の配信は主音声・副音声の両方が同じストリームに
     * 音声レンディションとして入っている** (サーバーが `audioTrack=all` を受けてマスタープレイリストを返す)。
     * その場合はストリームを作り直さず、hls.js / ネイティブ HLS のレンディション切替だけで済ませる
     */
    private setupLiveAudioTrackSwitch(): void {
        if (resolveLiveHlsUiMode(this.liveTimeshiftEnabled).audioTrackSwitch === false) return;
        this.setupAudioTrackSwitch({
            tracks: this.audioTracksKnown ? this.audioTracks : LiveHLSVideo.FALLBACK_AUDIO_TRACKS,
            current: this.currentAudioTrack,
            onSelect: track => this.switchLiveAudioTrack(track),
        });
    }

    /** ライブ音声を切り替え、同時配信レンディションが無ければストリームを再生成する。 */
    private async switchLiveAudioTrack(track: apid.AudioTrackSpecifier): Promise<void> {
        const embedded = this.isEmbeddedAudioSwitchMode(this.currentMode);
        const action = decideAudioTrackSwitch(this.pendingAudioTrack ?? this.currentAudioTrack, track, embedded);
        if (action === 'noop') return;
        this.invalidateLiveStart();
        const generation = this.liveStartGeneration;
        const superseded = (): boolean => this.lifetime.signal.aborted || generation !== this.liveStartGeneration;
        this.pendingAudioTrack = track;

        // 切替中に元の音声へ戻した場合は、再生中の配信をそのまま使う
        if (action !== 'embedded' && track === this.currentAudioTrack && !this.sourceStoppedForSwitch && this.videoState.getStreamId() !== null) {
            this.pendingAudioTrack = null;
            await this.videoState.stopCandidateStream();

            return;
        }

        let streamId: apid.StreamId | null = null;
        try {
            if (action === 'embedded') {
                const switched = await HlsAudioTrackUtil.switchAudioTrack(this.dp as any, track);
                if (superseded()) throw new Error('LiveHLSStartSuperseded');
                if (switched === true) {
                    this.currentAudioTrack = track;
                    this.pendingAudioTrack = null;

                    return;
                }
                // レンディションが揃っていない場合は下の再接続方式へフォールバックする
            }

            // 新しい配信の準備ができるまで旧配信を再生し続ける
            try {
                streamId = await this.videoState.start(this.channelId, this.currentMode, this.resolveStreamAudioTrack(track));
            } catch (err) {
                if (superseded()) throw new Error('LiveHLSStartSuperseded');
                // 空き不足はサーバが 5xx を返すため、その場合だけ旧配信を先に止めてやり直す。
                // 通信断などでは正常な旧配信を止めない
                const status = (err as { response?: { status?: number } } | null)?.response?.status;
                if (status === undefined || status < 500) throw err;
                this.sourceStoppedForSwitch = true;
                await this.videoState.stop();
                if (superseded()) throw new Error('LiveHLSStartSuperseded');
                streamId = await this.videoState.start(this.channelId, this.currentMode, this.resolveStreamAudioTrack(track));
            }
            if (superseded()) throw new Error('LiveHLSStartSuperseded');
            this.liveTimeshiftEnabled = isLiveTimeshiftEnabled(this.videoState.isTimeshiftEnabled());
            await this.waitForEnabled(streamId);
            if (superseded()) throw new Error('LiveHLSStartSuperseded');
            this.currentAudioTrack = this.liveTimeshiftEnabled ? 'main' : track;
            this.pendingAudioTrack = null;
            // 旧プレイヤーへの最後の操作を引き継ぐ。
            const resume = this.dp?.video.paused === false;
            this.initVideoSetting(resume);
            // Safari は autoplay を指定しないため、再生中だった場合は明示的に再開する
            if (resume) void this.resumeAutomatically();
            void this.videoState.stopPreviousStream().catch(err => console.error(err));
        } catch (err) {
            if (streamId !== null) void this.videoState.stopStream(streamId).catch(cleanupErr => console.error(cleanupErr));
            if (!superseded()) {
                this.pendingAudioTrack = null;
                // 旧配信が残っていなければ再接続へ回す
                if (this.videoState.getStreamId() === null) this.$emit('error', err);
            }
            throw err;
        }
        // 再接続で作り直したストリームは音声レンディションの選択が主音声へ戻る。
        // 画質切替の onPlaybackReady からしか選び直していなかったため、音声切替の
        // 再接続フォールバックではここまで副音声が反映されていなかった (Issue #31)
        void this.reapplyEmbeddedAudioTrack();
    }

    /** 切替中の音声を引き継いで配信を作り直せた場合に確定する。 */
    private commitPendingAudioTrack(): void {
        if (!this.pendingAudioTrack) return;
        this.currentAudioTrack = this.pendingAudioTrack;
        this.pendingAudioTrack = null;
    }

    /**
     * ストリームを作り直した後、選択中の音声レンディションを選び直す
     * (主音声は新しいストリームの既定値なので何もしなくてよい)
     *
     * **選び直しの要否は `embeddedAudioSwitch` フラグではなく、新しいストリームが実際に
     * 持つ音声レンディション数で判定する** (Issue #31)。フラグは playback-options の
     * 非同期取得が間に合わないと false のまま再接続へ落ちることがあるが、サーバーは
     * tsreadex 正規化済みならフラグに関係なく主・副 2 本の ES を map するため、
     * フラグだけで判定すると実際は 2 レンディションのストリームを選び直さずに見逃す
     * (詳細は `needsAudioTrackReapplyAfterReconnect()` のコメントを参照)。
     *
     * **適用に失敗した場合、内部状態と UI を実際に鳴っている主音声へ合わせる**。
     * 要求値のまま保持すると、次に同じ副音声をもう一度選んでも `decideAudioTrackSwitch` が
     * current === next で `noop` を返し、二度と切り替えられなくなる
     */
    private async reapplyEmbeddedAudioTrack(): Promise<void> {
        if (this.liveTimeshiftEnabled === true || HlsAudioTrackUtil.isSecondaryAudioTrack(this.currentAudioTrack) === false) {
            return;
        }

        const renditionCount = await HlsAudioTrackUtil.waitForAudioRenditionCount(this.dp as any);
        if (needsAudioTrackReapplyAfterReconnect(renditionCount, true) === false) {
            return;
        }

        const applied = await HlsAudioTrackUtil.switchAudioTrack(this.dp as any, this.currentAudioTrack);
        const resolved = resolveAppliedAudioTrack(this.currentAudioTrack, applied);
        if (resolved !== this.currentAudioTrack) {
            this.currentAudioTrack = resolved;
            // 選択状態が変わったので、音声パネルの表示 (選択中マーク) も合わせて更新する
            this.setupLiveAudioTrackSwitch();
        }
    }

    /**
     * 指定した mode (hls の再生プロファイル) が主音声・副音声を同時に配信できるか
     * (embeddedAudioSwitch.hls === true か) を返す
     * @param mode: number
     * @return boolean
     */
    private isEmbeddedAudioSwitchMode(mode: number): boolean {
        if (this.liveTimeshiftEnabled === true) return false;
        const profile = this.playbackProfiles.find(item => item.modes?.hls === mode);

        return profile?.embeddedAudioSwitch?.hls === true;
    }

    /**
     * ストリーム開始 API へ渡す音声トラック指定子を返す
     *
     * **主音声のときは embeddedAudioSwitch が分からなくても 'all' で開く**。playbackProfiles は
     * プレイヤー生成後に非同期で届くため、最初のストリームを開始する時点ではまだ空のことが多い。
     * サーバーは tsreadex を通さない cmd では 'all' を 'main' として扱うので、どちらの構成でも安全
     * @param track: apid.AudioTrackSpecifier
     * @return apid.AudioTrackSpecifier
     */
    private resolveStreamAudioTrack(track: apid.AudioTrackSpecifier): apid.AudioTrackSpecifier {
        return resolveStreamAudioTrackSpecifier(track, this.isEmbeddedAudioSwitchMode(this.currentMode));
    }

    /**
     * ストリームが有効になるまで待つ
     * @return Promise<void>
     */
    private waitForEnabled(expectedStreamId: apid.StreamId | null = this.videoState.getStreamId()): Promise<void> {
        this.enabledWait?.abort();
        const controller = new AbortController();
        this.enabledWait = controller;
        return new Promise<void>((resolve, reject) => {
            let timerId: ReturnType<typeof setTimeout> | undefined;
            let settled = false;
            const finish = (error?: Error): void => {
                if (settled) return;
                settled = true;
                clearTimeout(timerId);
                clearTimeout(deadline);
                controller.signal.removeEventListener('abort', onAbort);
                if (this.enabledWait === controller) this.enabledWait = null;
                controller.abort();
                if (error) reject(error);
                else resolve();
            };
            const onAbort = () => finish(new Error('LiveHLSStartSuperseded'));
            controller.signal.addEventListener('abort', onAbort, { once: true });
            const deadline = setTimeout(() => finish(new Error('StreamIsNotEnabled')), LiveHLSVideo.WAIT_ENABLED_LIMIT * 1000);
            const check = async (): Promise<void> => {
                try {
                    if (expectedStreamId === null || this.videoState.getStreamId() !== expectedStreamId) throw new Error('LiveHLSStartSuperseded');
                    const enabled = await this.videoState.isEnabled(controller.signal);
                    if (settled) return;
                    if (this.videoState.getStreamId() !== expectedStreamId) throw new Error('LiveHLSStartSuperseded');
                    if (enabled) finish();
                    else timerId = setTimeout(() => void check(), LiveHLSVideo.WAIT_ENABLED_INTERVAL_MS);
                } catch (err) {
                    if (!settled) finish(err instanceof Error ? err : new Error(String(err)));
                }
            };
            void check();
        });
    }
}

namespace LiveHLSVideo {
    export const AUDIO_INFO_TIMEOUT_MS = 3000;
    export const AUDIO_INFO_RETRY_MS = 5000;
    export const WAIT_ENABLED_LIMIT = 30; // ストリームが有効になるまで待つ最大秒数
    export const WAIT_ENABLED_INTERVAL_MS = 100;
}

namespace LiveHLSVideo {
    // 番組情報から音声トラックを求められなかったときに出す 2 択 (二か国語放送のデュアルモノラル前提)
    export const FALLBACK_AUDIO_TRACKS: apid.VideoAudioTrack[] = [
        { track: 'main', name: '主音声', streamIndex: 0, isDualMono: true, codec: null, language: null, channels: null },
        {
            track: 'sub',
            name: '副音声 (デュアルモノラル)',
            streamIndex: 0,
            isDualMono: true,
            codec: null,
            language: null,
            channels: null,
        },
    ];
}

export default toNative(LiveHLSVideo);
</script>

<style lang="sass" scoped>
.dplayer-wrap :deep(.dplayer-live-timeshift-enabled .dplayer-bar-wrap)
    display: none

.dplayer-wrap :deep(.dplayer-live-timeshift-enabled .dplayer-setting-audio)
    display: none

.dplayer-wrap :deep(.dplayer-live-timeshift-enabled .dplayer-subtitle-btn)
    display: none

.dplayer-wrap :deep(.dplayer-live-timeshift-range)
    position: absolute
    z-index: 3
    left: 20px
    bottom: 41px
    width: calc(100% - 40px)
    height: 23px
    margin: 0
    padding: 0
    cursor: pointer
    accent-color: #ffffff

.dplayer-wrap :deep(.dplayer-live-rewind-button)
    width: 36px
    min-width: 36px
    margin: 0 2px
    padding: 0
    color: #ffffff
    font-size: 11px
    line-height: 1

.dplayer-wrap :deep(.dplayer-mobile .dplayer-live-timeshift-range)
    bottom: 35px

@media (max-width: 380px)
    .dplayer-wrap :deep(.dplayer-live-rewind-button)
        width: 32px
        min-width: 32px
        font-size: 10px
</style>
