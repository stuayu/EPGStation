<template>
    <div class="recorded-hls-seek-frame" :class="{ 'recorded-hls-seeking': seekPending }" :aria-busy="seekPending">
        <!-- DPlayer owns its container classes. Vue must not replace them on seek. -->
        <div ref="container" class="dplayer-wrap"></div>
    </div>
</template>

<script lang="ts">
import BaseVideo from '@/components/video/BaseVideo';
import { isBufferedRecordedHlsTime, waitForRecordedHlsReplacement, waitForRecordedHlsStream } from './RecordedHlsSeek';
import { SelectablePlaybackContainer } from '../../../../src/util/PlaybackQualityOptionUtil';
import container from '@/model/ModelContainer';
import ISocketIOModel from '@/model/socketio/ISocketIOModel';
import IRecordedHLSStreamingVideoState from '@/model/state/recorded/streaming/IRecordedHLSStreamingVideoState';
import IVideoApiModel from '@/model/api/video/IVideoApiModel';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import DPlayerUtil from '@/util/DPlayerUtil';
import HlsAudioTrackUtil from '@/util/HlsAudioTrackUtil';
import StreamQualityUtil from '@/util/StreamQualityUtil';
import { DPlayerType } from 'dplayer';
import { Component, Prop, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';
import { resolveRecordedJikkyoPlaybackTime } from '../../../../src/util/RecordedJikkyoSync';
import { decideAudioTrackSwitch, needsAudioTrackReapplyAfterReconnect, resolveAppliedAudioTrack, resolveStreamAudioTrackSpecifier } from '../../../../src/util/AudioTrackSwitchDecision';

@Component({})
class RecordedHLSStreamingVideo extends BaseVideo {
    // キャプチャのファイル名に使う番組名 (BaseVideo で宣言し、@Prop はここで付ける)
    @Prop({ default: '' })
    public programName!: string;

    @Prop({ required: true })
    public recordedId!: apid.RecordedId;

    @Prop({ required: true })
    public mode!: number;

    @Prop({ default: undefined })
    public profile!: string | undefined;

    @Prop({ required: true })
    public videoFileId!: apid.VideoFileId;

    @Prop({ default: 0 })
    public playPosition!: number;

    @Prop({ default: null })
    public jikkyoChannelId!: string | null;

    @Prop({ default: () => [] })
    public playbackProfiles!: apid.PlaybackProfile[];

    @Prop({ default: () => [] })
    public selectablePlaybackContainers!: SelectablePlaybackContainer[];

    @Prop({ default: null })
    public jikkyoStartAt!: number | null;

    @Prop({ default: null })
    public jikkyoEndAt!: number | null;

    protected videoState = container.get<IRecordedHLSStreamingVideoState>('IRecordedHLSStreamingVideoState');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    private socketIoModel: ISocketIOModel = container.get<ISocketIOModel>('ISocketIOModel');
    // socket.io の通知はメソッドで受ける (クラスフィールドのコールバックだと this が Vue インスタンスにならず、画面へ反映されない)
    public async onUpdateStatus(): Promise<void> {
        const wasRecording = this.videoState.isRecording();
        await this.updateVideoInfo();
        if (wasRecording === true && this.videoState.isRecording() === false) {
            // 録画中は bounded probe なので、終了時に全体の ES 一覧へ更新する。
            await this.fetchChaptersAndAudioTracks();
            if (this.dp !== null) this.setupAudioTrackSwitchForRecorded();
        }
    }
    private basePlayPosition: number = 0;
    private dummyPlayPosition: number | null = null; // setCurrentTime が呼ばれている間に再生位置として返すダミー値
    public seekPending: boolean = false;
    private seekResume: boolean = false;
    private seekSubtitleVisible: boolean = false;
    private seekRate: number = 1;
    private seekGeneration: number = 0;
    private sourceWait: AbortController | null = null;
    private readonly lifetime = new AbortController();
    private streamLane: Promise<unknown> = Promise.resolve();
    private clearInitialCanplay: (() => void) | null = null;
    private updateDurationTimerId: ReturnType<typeof setTimeout> | undefined; // 録画中の番組の動画長を更新するためのタイマー
    private setCurrentTimeTimerId: ReturnType<typeof setTimeout> | undefined; // setCurrentTime を大量に呼び出さないようにするためのタイマー
    private qualityNames: string[] = []; // config の hls 視聴設定名一覧
    private currentMode: number = 0; // 再生中の視聴設定 (画質切替で更新される)
    private currentProfile: string | undefined;
    private videoApiModel: IVideoApiModel = container.get<IVideoApiModel>('IVideoApiModel');
    private audioTracks: apid.VideoAudioTrack[] = []; // 選択できる音声トラック
    private sceneSearch: apid.VideoSceneSearch | null = null;
    private currentAudioTrack: apid.AudioTrackSpecifier = 'main'; // 再生中の音声トラック
    private pendingAudioTrack: apid.AudioTrackSpecifier | null = null; // 切り替え中の目標音声

    /**
     * 録画再生時のニコニコ実況過去ログ取得情報を返す
     */
    protected getJikkyoKakologOption(): { jikkyoChannelId: string; startAt: number; endAt: number } | null {
        if (this.jikkyoChannelId === null || this.jikkyoStartAt === null || this.jikkyoEndAt === null) {
            return null;
        }
        return {
            jikkyoChannelId: this.jikkyoChannelId,
            startAt: this.jikkyoStartAt,
            endAt: this.jikkyoEndAt,
        };
    }

    public created(): void {
        // socket.io イベント
        this.socketIoModel.onUpdateState(this.onUpdateStatus);
    }

    public mounted(): void {
        this.containerElement = this.$refs.container as HTMLElement;
        this.basePlayPosition = Math.max(0, Number.isFinite(this.playPosition) ? this.playPosition : 0);
        this.videoState.setOnStreamLost(() => {
            // シーク中は作り直しの途中なので、そちらに任せる
            if (this.seekPending) return;
            this.replaceStream(this.getCurrentTime());
        });

        this.$nextTick(async () => {
            await this.videoState.clear();
            await this.updateVideoInfo();
            const fileSize = this.fetchVideoFileSizeForDataBroadcasting(this.videoFileId);
            if (this.lifetime.signal.aborted) return;

            // 画質切替用に視聴設定一覧を取得する
            const videoFileType = this.videoState.getVideoFileType(this.videoFileId);
            this.qualityNames = videoFileType === null ? [] : StreamQualityUtil.getRecordedModeNames(videoFileType, 'hls');
            this.currentMode = StreamQualityUtil.normalizeMode(this.qualityNames, this.mode);
            this.currentProfile = this.profile;

            // 録画中の場合は duration が変化するので定期的に timeupdate を発行する
            if (this.videoState.isRecording() === true) {
                this.updateDurationTimerId = setInterval(() => {
                    this.onTimeupdate();

                    // 録画中でなくなったらタイマーを止める
                    if (this.videoState.isRecording() === false) {
                        clearInterval(this.updateDurationTimerId);
                    }
                }, 1000);
            }

            // チャプター・音声トラックを先に取得しておく (DPlayer 生成時に必要)
            await Promise.all([fileSize, this.fetchChaptersAndAudioTracks()]);

            if (this.lifetime.signal.aborted) return;
            // HLS stream 開始
            try {
                await this.inStreamLane(async () => {
                    if (this.lifetime.signal.aborted) return;
                    await this.videoState.start(
                        this.videoFileId,
                        this.basePlayPosition,
                        this.currentMode,
                        this.resolveStreamAudioTrack(this.currentAudioTrack),
                        this.currentProfile,
                    );
                    if (this.lifetime.signal.aborted) return;
                    await this.prepareStream(() => {
                        if (!this.lifetime.signal.aborted) this.initVideoSetting();
                    });
                });
            } catch (error) {
                if (!this.lifetime.signal.aborted) {
                    this.snackbarState.open({ color: 'error', text: 'ストリーム開始に失敗' });
                    this.onError(error);
                }
            }
        });
    }

    /**
     * チャプターと音声トラックを取得する
     * どちらも取得に失敗しても再生自体は続けられるため、エラーは握りつぶしてログに残すだけにする
     * @return Promise<void>
     */
    private async fetchChaptersAndAudioTracks(): Promise<void> {
        await Promise.all([
            this.videoApiModel.getChapters(this.videoFileId).then(chapters => this.setChapters(chapters)).catch(err => console.error(err)),
            this.videoApiModel.getAudioTracks(this.videoFileId).then(audioTracks => { this.audioTracks = audioTracks; }).catch(err => {
                console.error(err);
                this.audioTracks = [];
            }),
            this.videoApiModel.getSceneSearch(this.videoFileId).then(sceneSearch => { this.sceneSearch = sceneSearch; }).catch(err => {
                console.error(err);
                this.sceneSearch = null;
            }),
        ]);
    }

    /**
     * ストリームが有効化になるまで待つ
     * @return Promise<void>
     */
    private waitForEnabled(signal: AbortSignal = this.lifetime.signal): Promise<void> {
        if (this.videoState.getStreamId() === null) return Promise.reject(new Error('StreamIdIsNull'));
        return waitForRecordedHlsStream(requestSignal => this.videoState.isEnabled(requestSignal), signal);
    }

    /** Stop extending a failed allocation immediately without delaying the error notification. */
    private async prepareStream(ready: () => void = () => undefined): Promise<void> {
        try {
            await this.waitForEnabled();
            if (this.lifetime.signal.aborted) throw new Error('RecordedHlsUnmounted');
            ready();
        } catch (error) {
            void this.videoState.stop().catch(stopError => console.error(stopError));
            throw error;
        }
    }

    /** Only one stream mutation for this player can execute at a time. */
    private inStreamLane<T>(work: () => Promise<T>): Promise<T> {
        const result = this.streamLane.then(work);
        this.streamLane = result.catch(() => undefined);
        return result;
    }

    /**
     * socket.io での状態更新通知時処理
     * @return Promise<void>
     */
    private async updateVideoInfo(): Promise<void> {
        await this.videoState.fetchInfo(this.recordedId, this.videoFileId);
        if (this.videoState.isRecording() === false) {
            clearInterval(this.updateDurationTimerId);
        }
    }

    public async beforeUnmount(): Promise<void> {
        this.lifetime.abort();
        this.sourceWait?.abort();
        this.clearInitialCanplay?.();
        // socket.io イベント
        this.socketIoModel.offUpdateState(this.onUpdateStatus);

        clearInterval(this.updateDurationTimerId);
        clearTimeout(this.setCurrentTimeTimerId);

        super.beforeUnmount();

        await this.inStreamLane(() => this.videoState.stop()).catch(() => {
            this.snackbarState.open({
                color: 'error',
                text: 'ストリーム停止に失敗',
            });
        });
    }

    /**
     * video 再生初期設定
     */
    protected initVideoSetting(autoStart = true): void {
        this.clearInitialCanplay?.();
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

        if (this.dp === null) {
            // 初回生成
            // プレイヤー上から画質 (エンコード設定) を切り替えられるよう quality リストを生成する
            const qualities = StreamQualityUtil.createQualityList(this.qualityNames, videoSrc, 'hls');

            const options: DPlayerType.Options = {
                container: this.containerElement,
                autoplay: true,
                live: false,
                hotkey: true,
                video:
                    qualities.length > 0
                        ? ({
                              quality: qualities,
                              defaultQuality: this.currentMode,
                          } as DPlayerType.Options['video'])
                        : {
                              url: videoSrc,
                              type: 'hls',
                          },
                subtitle: {
                    type: 'aribb24',
                },
                pluginOptions: {
                    // hls.js 使用時 (Safari 以外) の設定
                    // サーバーの録画済み HLS は通常の HLS (#EXT-X-PART を出さない) で配信する。
                    // 以前は LL-HLS (#EXT-X-PART) として配信していたが、WebKit のネイティブ HLS が
                    // 再生位置のセグメントと同時にライブ端のパート (#EXT-X-PRELOAD-HINT) も先取りするため、
                    // サーバー側の「取得済みセグメント (lastServedSeq)」の判定がライブ端へ跳んでしまい、
                    // エンコード先行量に比例した抑制が効かなくなっていた (実測: 9.8 分の録画を 28 秒でエンコード完了、
                    // 保持窓を追い越して 180 秒地点で再生が止まる)。lowLatencyMode を無効にして
                    // hls.js 側もパート単位の先読み・ブロッキングプレイリスト要求を行わないようにする
                    // (詳細は doc/streaming-refresh.md、doc/changelog-fork.md 2026-09-12 を参照)。
                    hls: {
                        lowLatencyMode: false,
                        // 録画 HLS は更新中でも先頭から再生する。未指定だと hls.js がライブ端から開始する。
                        startPosition: 0,
                        // 録画済みは保持窓 (約 180 秒) の直前まで先読みし、再生中のバッファ枯れを避ける。
                        maxBufferLength: 150,
                        maxMaxBufferLength: 180,
                        maxLiveSyncPlaybackRate: 1,
                        // 巻き戻し操作に応えるため、再生済み範囲は長めに保持する
                        backBufferLength: 90,
                        fragLoadingMaxRetry: 2,
                        fragLoadingRetryDelay: 200,
                        manifestLoadingMaxRetry: 2,
                        manifestLoadingRetryDelay: 200,
                    } as any,
                    aribb24: DPlayerUtil.createAribb24Options(),
                },
            };

            // チャプターをシークバー上のマーカーとして表示する
            this.applyChapterHighlights(options, this.getDuration());

            this.createPlayer(options);
            this.installSceneSearchControls(this.sceneSearch);
            this.installSeekToggle();
            this.setPlaybackProfiles(this.playbackProfiles, 'hls', this.currentProfile ?? 'auto', undefined, undefined, this.currentMode);
            // ストリームを作り直した直後 (シーク・画質切替) は音声レンディションの選択が主音声へ戻る
            void this.reapplyEmbeddedAudioTrack();
            this.setupAudioTrackSwitchForRecorded();

            // 画質切替時は現在の再生位置からストリームを作り直してから url を差し替える
            this.setupQualitySwitch({
                container: 'hls',
                resolveUrl: (mode, _container, profileId) => this.restartStream(mode, profileId),
                resetCurrentTime: true,
                onSwitched: (mode, profileId) => {
                    this.currentMode = mode;
                    this.currentProfile = profileId;
                },
            });
        } else {
            // seek によるストリーム再生成
            this.switchVideo({ url: videoSrc, type: 'hls' });
            // ストリームを作り直すとレンディション選択が主音声へ戻る。シークだけでなく、
            // 音声切替の再接続フォールバック (setupAudioTrackSwitchForRecorded 参照) も
            // この分岐 (dp が既存) を通るため、ここで選び直さないと副音声を選んでも
            // 主音声のまま鳴り続ける (Issue #31)
            void this.reapplyEmbeddedAudioTrack();
        }

        if (autoStart && this.dp !== null) {
            const player = this.dp;
            const listener = (): void => {
                cleanup();
                if (this.dp === player && !this.seekPending) player.play();
            };
            const cleanup = (): void => {
                player.off('canplay', listener);
                if (this.clearInitialCanplay === cleanup) this.clearInitialCanplay = null;
            };
            this.clearInitialCanplay = cleanup;
            player.on('canplay', listener);
        }
    }

    // DPlayer calls toggle() directly from its own buttons, not BaseVideo.play/pause.
    private installSeekToggle(): void {
        if (this.dp === null) return;
        const player = this.dp;
        const toggle = player.toggle.bind(player);
        player.toggle = (): void => {
            if (this.seekPending) this.setPendingPlayIntent(!this.seekResume);
            else toggle();
        };
    }

    private setPendingPlayIntent(resume: boolean): void {
        this.seekResume = resume;
        // Update DPlayer's button, without asking the old video to play.
        if (resume) this.dp?.play(true);
        else this.dp?.pause(true);
    }

    public async play(): Promise<void> {
        if (this.seekPending) this.setPendingPlayIntent(true);
        else await super.play();
    }

    public pause(): void {
        if (this.seekPending) this.setPendingPlayIntent(false);
        else super.pause();
    }

    public paused(): boolean {
        return this.seekPending ? !this.seekResume : super.paused();
    }

    protected getVirtualTimelinePaused(): boolean {
        return this.seekPending ? !this.seekResume : super.getVirtualTimelinePaused();
    }

    protected canSeekInVirtualTimelineSource(time: number): boolean {
        return this.dp !== null && !this.seekPending && isBufferedRecordedHlsTime(this.dp.video.buffered, time);
    }

    public setPlaybackRate(rate: number): void {
        if (this.seekPending && Number.isFinite(rate) && rate > 0) this.seekRate = rate;
        super.setPlaybackRate(rate);
    }

    /**
     * 指定した mode で現在の再生位置からストリームを作り直し、新しい m3u8 の url を返す
     * @param mode: number
     * @return Promise<string> m3u8 の url
     */
    private async restartStream(mode: number, profile?: string): Promise<string> {
        return this.inStreamLane(async () => {
            if (this.lifetime.signal.aborted || this.seekPending) throw new Error('RecordedHlsSeekPending');
            const playPosition = this.clampStartPosition(this.getCurrentTime());
            await this.videoState.stop();
            if (this.lifetime.signal.aborted) throw new Error('RecordedHlsUnmounted');
            const audioTrack = this.pendingAudioTrack ?? this.currentAudioTrack;
            await this.videoState.start(this.videoFileId, playPosition, mode, this.resolveStreamAudioTrack(audioTrack), profile);
            await this.prepareStream();
            this.currentAudioTrack = audioTrack;
            this.pendingAudioTrack = null;
            const streamId = this.videoState.getStreamId();
            if (streamId === null) throw new Error('StreamIdIsNull');
            this.basePlayPosition = playPosition;
            this.currentMode = mode;
            this.currentProfile = profile;
            return `./streamfiles/stream${streamId}.m3u8`;
        });
    }

    /**
     * DPlayer の設定 > 音声パネルへ音声トラック切替を組み込む
     *
     * **embeddedAudioSwitch.hls が true の配信は主音声・副音声の両方が同じストリームに
     * 音声レンディションとして入っている** (サーバーが `audioTrack=all` を受けてマスタープレイリストを返す)。
     * その場合はストリームを作り直さず、hls.js / ネイティブ HLS のレンディション切替だけで済ませる。
     * そうでない配信は従来どおり「現在の再生位置からストリームを再生成して url を差し替える」
     */
    private setupAudioTrackSwitchForRecorded(): void {
        this.setupAudioTrackSwitch({
            tracks: this.audioTracks,
            current: this.currentAudioTrack,
            onSelect: async track =>
                this.inStreamLane(async () => {
                    if (this.lifetime.signal.aborted || this.seekPending) throw new Error('RecordedHlsSeekPending');
                    const action = decideAudioTrackSwitch(this.currentAudioTrack, track, this.isEmbeddedAudioSwitchMode(this.currentMode));
                    if (action === 'noop') return;

                    if (action === 'embedded') {
                        const switched = await HlsAudioTrackUtil.switchAudioTrack(this.dp as any, track);
                        if (switched === true) {
                            this.currentAudioTrack = track;

                            return;
                        }
                        // レンディションの確認は数秒かかるため、その間の離脱とシークを確かめる
                        if (this.lifetime.signal.aborted) throw new Error('RecordedHlsSeekSuperseded');
                        if (this.seekPending) {
                            // 後から積まれたシークに目標の音声を引き継ぐ
                            this.pendingAudioTrack = track;
                            throw new Error('RecordedHlsSeekSuperseded');
                        }
                        // レンディションが揃っていない場合は下の再接続方式へフォールバックする
                    }

                    const playPosition = this.clampStartPosition(this.getCurrentTime());
                    const player = this.dp;
                    if (player === null) throw new Error('RecordedHlsPlayerMissing');
                    const generation = ++this.seekGeneration;
                    this.sourceWait?.abort();
                    const request = new AbortController();
                    this.sourceWait = request;
                    const current = (): boolean => !this.lifetime.signal.aborted && !request.signal.aborted && this.seekGeneration === generation;
                    const previousTrack = this.currentAudioTrack;
                    this.pendingAudioTrack = track;
                    this.seekResume = !this.paused();
                    this.seekPending = true;
                    this.seekRate = player.video.playbackRate;
                    this.seekSubtitleVisible = this.isShowingSubtitle();
                    this.clearInitialCanplay?.();
                    player.pause();
                    this.setPendingPlayIntent(this.seekResume);
                    try {
                        await this.videoState.stop();
                        if (!current()) throw new Error('RecordedHlsSeekSuperseded');
                        await this.videoState.start(this.videoFileId, playPosition, this.currentMode, this.resolveStreamAudioTrack(track), this.currentProfile);
                        if (!current()) throw new Error('RecordedHlsSeekSuperseded');
                        await this.waitForEnabled(request.signal);
                        if (!current()) throw new Error('RecordedHlsSeekSuperseded');
                        this.basePlayPosition = playPosition;
                        this.currentAudioTrack = track;
                        this.pendingAudioTrack = null;
                        await waitForRecordedHlsReplacement(player.video, () => this.initVideoSetting(false), request.signal);
                        if (!current()) throw new Error('RecordedHlsSeekSuperseded');
                        player.video.playbackRate = this.seekRate;
                        if (this.seekSubtitleVisible) this.showSubtitle();
                        const resume = this.seekResume;
                        this.seekPending = false;
                        if (resume) await this.resumeAutomatically();
                        else super.pause();
                    } catch (error) {
                        // シークに置き換えられた場合、目標の音声はシーク側が引き継ぐ
                        if (!current()) throw new Error('RecordedHlsSeekSuperseded');
                        this.pendingAudioTrack = null;
                        this.currentAudioTrack = previousTrack;
                        this.seekPending = false;
                        // 旧配信は停止済みなので、元の音声で同じ位置から作り直す
                        this.replaceStream(playPosition, this.seekResume);
                        throw error;
                    }
                }),
        });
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
     * current === next で `noop` を返し、二度と切り替えられなくなる (「主音声に切り替えてから
     * もう一度副音声を選ぶと効く」という報告された症状はこれが原因)
     */
    private async reapplyEmbeddedAudioTrack(): Promise<void> {
        if (HlsAudioTrackUtil.isSecondaryAudioTrack(this.currentAudioTrack) === false) {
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
            this.setupAudioTrackSwitchForRecorded();
        }
    }

    /**
     * 指定した mode (hls の再生プロファイル) が主音声・副音声を同時に配信できるか
     * (embeddedAudioSwitch.hls === true か) を返す
     * @param mode: number
     * @return boolean
     */
    private isEmbeddedAudioSwitchMode(mode: number): boolean {
        const profile = this.playbackProfiles.find(item => item.modes?.hls === mode);

        return profile?.embeddedAudioSwitch?.hls === true;
    }

    /**
     * ストリーム開始 API へ渡す音声トラック指定子を返す
     *
     * **主音声のときは embeddedAudioSwitch が分からなくても 'all' で開く**。playbackProfiles は
     * プレイヤー生成後に非同期で届くため、最初のストリームを開始する時点ではまだ空のことが多い。
     * サーバーは tsreadex を通さない cmd (録画済みファイル入力を含む) では 'all' を 'main' として扱う
     * @param track: apid.AudioTrackSpecifier
     * @return apid.AudioTrackSpecifier
     */
    private resolveStreamAudioTrack(track: apid.AudioTrackSpecifier): apid.AudioTrackSpecifier {
        return resolveStreamAudioTrackSpecifier(track, this.isEmbeddedAudioSwitchMode(this.currentMode));
    }

    /**
     * DPlayer のシークバーを動画全体の時間軸で扱う
     * @return boolean
     */
    protected isEnabledVirtualTimeline(): boolean {
        return true;
    }

    /**
     * データ放送 (BML) の接続パラメータ
     */
    public getDataBroadcastingParam() {
        return this.buildRecordedDataBroadcastingParam(this.videoFileId);
    }

    /**
     * 動画の長さを返す (秒)
     * @return number
     */
    public getDuration(): number {
        return this.videoState.getDuration();
    }

    /**
     * エンコード済みの位置を動画全体の時間軸で返す (秒)
     * HLS はプレイリストの長さがエンコード済みの長さになる
     * @return number
     */
    public getEncodedTime(): number {
        const streamDuration = super.getDuration();
        const encoded = Math.max(isFinite(streamDuration) === true ? streamDuration : 0, super.getEncodedTime());

        return Math.min(this.basePlayPosition + encoded, this.getDuration());
    }

    /**
     * 動画の現在再生位置を返す (秒)
     * @return number
     */
    public getCurrentTime(): number {
        if (this.dummyPlayPosition !== null) {
            return this.dummyPlayPosition;
        }

        return this.dp === null ? 0 : this.basePlayPosition + super.getCurrentTime();
    }

    /** ストリーム再生成中のダミー位置を実況同期へ渡さない */
    protected getJikkyoPlaybackTime(): number | null {
        return resolveRecordedJikkyoPlaybackTime(this.getCurrentTime(), this.dummyPlayPosition !== null);
    }

    /**
     * 再生位置設定
     * @param time: number (秒)
     * @param resume?: boolean ストリーム作り直し後に再生を再開するか (シーク前の再生状態)
     */
    public setCurrentTime(time: number, resume?: boolean): void {
        if (this.dp === null || !Number.isFinite(time) || time < 0 || this.lifetime.signal.aborted) return;

        const localTime = time - this.basePlayPosition;
        if (this.canSeekInVirtualTimelineSource(localTime)) {
            super.setCurrentTime(localTime, resume);
            this.onTimeupdate();
            return;
        }

        this.replaceStream(time, resume);
    }

    /**
     * 配信を開始する位置を終端の手前に抑える
     * (終端ちょうどから開くと中身が 0 秒の配信になり、黒画面のまま再生できなくなる)
     */
    private clampStartPosition(position: number): number {
        const endMargin = 3; // 配信開始位置と終端の間に残す秒数
        const duration = this.getDuration();

        return duration > 0 ? Math.min(position, Math.max(0, duration - endMargin)) : position;
    }

    /** 指定位置からストリームを作り直す */
    private replaceStream(time: number, resume?: boolean): void {
        if (this.dp === null || this.lifetime.signal.aborted) return;

        time = this.clampStartPosition(time);
        this.resetCmSkipStateForSeek(time);
        this.$emit('playbackTransition');
        this.beginRecordedJikkyoTransition();
        const resumePlayback = resume ?? !this.paused();
        if (!this.seekPending) {
            this.seekSubtitleVisible = this.isShowingSubtitle();
            this.seekRate = this.dp.video.playbackRate;
        }
        const generation = ++this.seekGeneration;
        this.sourceWait?.abort();
        const request = new AbortController();
        this.sourceWait = request;
        this.dummyPlayPosition = time;
        this.seekPending = true;
        this.clearInitialCanplay?.();
        this.dp.pause();
        this.setPendingPlayIntent(resumePlayback);
        this.onTimeupdate();

        clearTimeout(this.setCurrentTimeTimerId);
        this.setCurrentTimeTimerId = setTimeout(() => {
            void this.inStreamLane(() => this.seekReplacement(time, generation, request.signal));
        }, 200);
    }

    private async seekReplacement(time: number, generation: number, signal: AbortSignal): Promise<void> {
        const current = (): boolean => !this.lifetime.signal.aborted && !signal.aborted && this.seekGeneration === generation;
        if (!current()) return;
        const player = this.dp;
        if (player === null) return;

        this.disabledSubtitle();
        const audioTrack = this.pendingAudioTrack ?? this.currentAudioTrack;
        try {
            await this.videoState.stop();
            if (!current()) return;
            await this.videoState.start(this.videoFileId, time, this.currentMode, this.resolveStreamAudioTrack(audioTrack), this.currentProfile);
            if (!current()) return;
            await this.waitForEnabled(signal);
            if (!current() || this.dp !== player) return;
            const switchedAudio = this.pendingAudioTrack !== null;
            this.currentAudioTrack = audioTrack;
            this.pendingAudioTrack = null;
            await waitForRecordedHlsReplacement(player.video, () => this.initVideoSetting(false), signal);
            if (!current() || this.dp !== player) return;
            // 音声切替をシークが引き継いだ場合は、選択表示と通知を完了状態にする
            if (switchedAudio) {
                this.setupAudioTrackSwitchForRecorded();
                (player as any).notice?.('音声を切り替えました', 2000);
            }
            this.basePlayPosition = time;
            player.video.playbackRate = this.seekRate;
            if (this.seekSubtitleVisible) this.showSubtitle();
            const resumePlayback = this.seekResume;
            this.dummyPlayPosition = null;
            this.seekPending = false;
            this.completeRecordedJikkyoSeek(time);
            this.onTimeupdate();
            if (resumePlayback) await this.resumeAutomatically();
            else super.pause();
        } catch (error) {
            if (!current()) return;
            if (this.pendingAudioTrack !== null) {
                this.pendingAudioTrack = null;
                this.setupAudioTrackSwitchForRecorded();
            }
            void this.videoState.stop().catch(stopError => console.error(stopError));
            if (this.seekSubtitleVisible) this.showSubtitle();
            this.dummyPlayPosition = null;
            this.seekPending = false;
            super.pause();
            this.snackbarState.open({ color: 'error', text: '指定した位置へ移動できませんでした。もう一度シークしてください。' });
            this.onError(error);
        }
    }
}

export default toNative(RecordedHLSStreamingVideo);
</script>

<style scoped>
.recorded-hls-seek-frame {
    width: 100%;
    height: 100%;
    min-height: 0;
}
/* Keep controls available while the old decoded frame is not the requested position. */
.recorded-hls-seeking :deep(.dplayer-video-wrap) {
    opacity: 0;
}
.recorded-hls-seeking {
    background: #000;
}
</style>
