<template>
    <div ref="container" class="dplayer-wrap"></div>
</template>

<script lang="ts">
import BaseVideo from '@/components/video/BaseVideo';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import {
    createAutoLiveBufferState,
    getHlsTimeshiftBufferConfig,
    transitionAutoLiveBufferState,
} from '@/util/LiveBufferProfileUtil';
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
import { decideAudioTrackSwitch, needsAudioTrackReapplyAfterReconnect, resolveAppliedAudioTrack } from '../../../../src/util/AudioTrackSwitchDecision';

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
    private autoBufferState = createAutoLiveBufferState(Date.now());
    private autoBufferTimer: ReturnType<typeof setInterval> | undefined;
    private liveStartGeneration = 0;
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

    private getLiveBufferConfig() {
        const profile = container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue().liveBufferProfile;
        return getHlsTimeshiftBufferConfig(profile, this.autoBufferState.level, this.liveTimeshiftEnabled);
    }

    protected onWaiting(): void {
        if (container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue().liveBufferProfile === 'auto') {
            this.autoBufferState = transitionAutoLiveBufferState(this.autoBufferState, 'waiting', Date.now());
        }
        super.onWaiting();
    }

    private startAutoBufferTimer(): void {
        this.autoBufferTimer = setInterval(() => {
            const video = this.dp?.video;
            const event = video && !video.paused && video.readyState >= 3 ? 'tick' : 'inactive';
            this.autoBufferState = transitionAutoLiveBufferState(this.autoBufferState, event, Date.now());
        }, 10000);
    }


    public async mounted(): Promise<void> {
        this.startAutoBufferTimer();
        this.containerElement = this.$refs.container as HTMLElement;
        this.socketIoModel.onUpdateOnAirProgram(this.onUpdateOnAirProgram);

        this.qualityNames = StreamQualityUtil.getLiveModeNames('hls');
        this.currentMode = StreamQualityUtil.normalizeMode(this.qualityNames, this.mode);

        // 放送中番組の音声 ES から選べる音声トラックを求める (取れなくても再生は続ける)
        const generation = ++this.audioTrackUpdateGeneration;
        try {
            const tracks = await this.channelsApiModel.getLiveAudioTracks(this.channelId);
            if (generation === this.audioTrackUpdateGeneration) {
                this.audioTracks = tracks;
                this.audioTracksKnown = true;
            }
        } catch (err) {
            console.error(err);
            this.audioTracksKnown = false;
        }

        await this.retryLiveStart();
    }

    /** プレイヤー生成前の開始失敗も親の再試行ループへ通知する。 */
    public async retryLiveStart(): Promise<void> {
        const generation = ++this.liveStartGeneration;
        try {
            const streamId = await this.videoState.start(this.channelId, this.currentMode, this.resolveStreamAudioTrack(this.currentAudioTrack));
            this.liveTimeshiftEnabled = isLiveTimeshiftEnabled(this.videoState.isTimeshiftEnabled());
            if (this.liveTimeshiftEnabled === true) this.currentAudioTrack = 'main';
            await this.waitForEnabled(streamId);
            if (generation !== this.liveStartGeneration) return;
            if (this.videoState.getStreamId() === null) throw new Error('StreamIdIsNull');
            this.initVideoSetting();
            void this.videoState.stopPreviousStream().catch(err => console.error(err));
        } catch (err) {
            if (generation !== this.liveStartGeneration) return;
            console.error(err);
            this.$emit('error', err);
        }
    }

    public invalidateLiveStart(): void {
        this.liveStartGeneration++;
        this.videoState.invalidatePendingStart();
    }

    public cancelQualitySwitch(id: number, preserveSettings = false): boolean {
        if (this.getActiveQualitySwitchId() === id) this.invalidateLiveStart();
        return super.cancelQualitySwitch(id, preserveSettings);
    }

    public async beforeUnmount(): Promise<void> {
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
    public async onUpdateOnAirProgram(payload: { channelIds: number[] }): Promise<void> {
        if (payload.channelIds.includes(this.channelId) === false) return;

        const generation = ++this.audioTrackUpdateGeneration;
        try {
            const tracks = await this.channelsApiModel.getLiveAudioTracks(this.channelId);
            if (generation !== this.audioTrackUpdateGeneration) return;

            const previous = this.currentAudioTrack;
            this.audioTracks = tracks;
            this.audioTracksKnown = true;
            if (this.liveTimeshiftEnabled === true) {
                this.currentAudioTrack = 'main';
                return;
            }
            const next = ProgramAudioTrackUtil.resolveCurrentTrack(tracks, previous);
            this.currentAudioTrack = next;
            this.setupLiveAudioTrackSwitch();
            if (next !== previous && this.dp !== null) {
                await this.switchLiveAudioTrack(next);
            }
        } catch (err) {
            console.error(err);
        }
    }

    /**
     * video 再生初期設定
     */
    protected initVideoSetting(): void {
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
            autoplay: UaUtil.isSafari() === false,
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
                // 2 パート = 1 セグメントになる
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
        const generation = this.liveStartGeneration;
        let started: apid.StreamId | null = null;
        try {
            started = await this.videoState.start(this.channelId, mode, this.resolveStreamAudioTrack(this.currentAudioTrack));
            this.liveTimeshiftEnabled = isLiveTimeshiftEnabled(this.videoState.isTimeshiftEnabled());
            if (this.liveTimeshiftEnabled === true) this.currentAudioTrack = 'main';
            await this.waitForEnabled(started);
            if (generation !== this.liveStartGeneration) throw new Error('LiveHLSStartSuperseded');
        } catch (err) {
            // 切替前のストリームは再生継続用に残し、新しく作ったストリームだけ回収する。
            if (generation === this.liveStartGeneration) {
                if (started !== null && this.videoState.getStreamId() === started) {
                    await this.videoState.stopCurrentStream().catch(cleanupErr => console.error(cleanupErr));
                }
                this.liveTimeshiftEnabled = isLiveTimeshiftEnabled(this.videoState.isTimeshiftEnabled());
                this.attachLiveTimeshiftControls();
                this.setupLiveAudioTrackSwitch();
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
        const action = decideAudioTrackSwitch(this.currentAudioTrack, track, this.isEmbeddedAudioSwitchMode(this.currentMode));
        if (action === 'noop') return;

        if (action === 'embedded') {
            const switched = await HlsAudioTrackUtil.switchAudioTrack(this.dp as any, track);
            if (switched === true) {
                this.currentAudioTrack = track;

                return;
            }
            // レンディションが揃っていない場合は下の再接続方式へフォールバックする
        }

        await this.videoState.stop();
        await this.videoState.start(this.channelId, this.currentMode, this.resolveStreamAudioTrack(track));
        this.liveTimeshiftEnabled = isLiveTimeshiftEnabled(this.videoState.isTimeshiftEnabled());
        if (this.liveTimeshiftEnabled === true) this.currentAudioTrack = 'main';
        await this.waitForEnabled();
        if (this.liveTimeshiftEnabled === false) this.currentAudioTrack = track;
        this.initVideoSetting();
        // 再接続で作り直したストリームは音声レンディションの選択が主音声へ戻る。
        // 画質切替の onPlaybackReady からしか選び直していなかったため、音声切替の
        // 再接続フォールバックではここまで副音声が反映されていなかった (Issue #31)
        void this.reapplyEmbeddedAudioTrack();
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
        return HlsAudioTrackUtil.isSecondaryAudioTrack(track) === false || this.isEmbeddedAudioSwitchMode(this.currentMode) === true ? 'all' : track;
    }

    /**
     * ストリームが有効になるまで待つ
     * @return Promise<void>
     */
    private waitForEnabled(expectedStreamId: apid.StreamId | null = this.videoState.getStreamId()): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            const startedAt = Date.now();
            let timerId: ReturnType<typeof setTimeout> | undefined;
            let settled = false;
            const check = async (): Promise<void> => {
                try {
                    if (expectedStreamId === null || this.videoState.getStreamId() !== expectedStreamId) throw new Error('LiveHLSStartSuperseded');
                    if ((await this.videoState.isEnabled()) === true) {
                        if (this.videoState.getStreamId() !== expectedStreamId) throw new Error('LiveHLSStartSuperseded');
                        settled = true;
                        if (typeof timerId !== 'undefined') clearTimeout(timerId);
                        resolve();
                        return;
                    }
                    if (Date.now() - startedAt >= LiveHLSVideo.WAIT_ENABLED_LIMIT * 1000) {
                        settled = true;
                        reject(new Error('StreamIsNotEnabled'));
                        return;
                    }
                    if (settled === false) timerId = setTimeout(() => void check(), LiveHLSVideo.WAIT_ENABLED_INTERVAL_MS);
                } catch (err) {
                    settled = true;
                    reject(err);
                }
            };
            void check();
        });
    }
}

namespace LiveHLSVideo {
    export const WAIT_ENABLED_LIMIT = 30; // ストリームが有効になるまで待つ最大秒数
    export const WAIT_ENABLED_INTERVAL_MS = 200;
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
