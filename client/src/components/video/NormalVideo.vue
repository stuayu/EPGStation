<template>
    <div ref="container" class="dplayer-wrap"></div>
</template>

<script lang="ts">
import BaseVideo from '@/components/video/BaseVideo';
import container from '@/model/ModelContainer';
import IVideoApiModel from '@/model/api/video/IVideoApiModel';
import IStreamApiModel from '@/model/api/streams/IStreamApiModel';
import DPlayerUtil from '@/util/DPlayerUtil';
import StreamSupportUtil from '@/util/StreamSupportUtil';
import UaUtil from '@/util/UaUtil';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { shouldAutoplayPlayback } from '../../../../src/util/PlaybackAutoplayUtil';
import { DPlayerType } from 'dplayer';
import { Deinterlacer, supportsDeinterlace } from 'mpeg2toh264/yadif';
import { Component, Prop, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

@Component({})
class NormalVideo extends BaseVideo {
    // キャプチャのファイル名に使う番組名 (BaseVideo で宣言し、@Prop はここで付ける)
    @Prop({ default: '' })
    public programName!: string;

    @Prop({ required: true })
    public videoSrc!: string;

    @Prop({ default: null })
    public videoFileId!: apid.VideoFileId | null;

    @Prop({ default: 'normal' })
    public playbackType!: 'normal' | 'mpegts' | 'mpeg2toh264' | 'hls';

    /** playbackType が hls のとき、サーバーで圧縮して配信する外部機器の録画の指定 */
    @Prop({ default: null })
    public externalHls!: { deviceId: number; itemId: number; resource: number; profileId: string; startSec: number; serviceId: number | null } | null;

    /**
     * 外部機器の録画の再生方式メニュー (設定 > 画質)。選ぶと externalMenuSelect を出し、親が再生を作り直す。
     * 選択はこのコンポーネントでは再生せず、DPlayer の画質切替 (URL の差し替え) も使わない
     */
    @Prop({ default: null })
    public externalMenu!: { names: string[]; currentIndex: number } | null;

    @Prop({ default: null })
    public jikkyoChannelId!: string | null;

    @Prop({ default: null })
    public jikkyoStartAt!: number | null;

    @Prop({ default: null })
    public jikkyoEndAt!: number | null;

    private videoApiModel: IVideoApiModel = container.get<IVideoApiModel>('IVideoApiModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    private streamApiModel: IStreamApiModel = container.get<IStreamApiModel>('IStreamApiModel');
    /** サーバーで圧縮した HLS の配信 id。画面を離れたときに止める */
    private hlsStreamId: apid.StreamId | null = null;
    private hlsKeepTimerId: number | null = null;

    public mounted(): void {
        this.containerElement = this.$refs.container as HTMLElement;

        this.$nextTick(async () => {
            if (this.playbackType === 'hls') {
                await this.startExternalHls();
                return;
            }
            if (this.videoFileId !== null) {
                await this.fetchChapters(this.videoFileId);
                void this.fetchVideoFileSizeForDataBroadcasting(this.videoFileId);
            }

            this.initVideoSetting();
        });
    }

    /**
     * 録画ファイルのチャプターを取得する
     * 取得に失敗しても再生自体は続けられるため、エラーはログに残すだけにする
     * @param videoFileId: apid.VideoFileId
     * @return Promise<void>
     */
    private async fetchChapters(videoFileId: apid.VideoFileId): Promise<void> {
        try {
            this.setChapters(await this.videoApiModel.getChapters(videoFileId));
        } catch (err) {
            console.error(err);
        }
    }

    /**
     * データ放送 (BML) の接続パラメータ
     */
    public getDataBroadcastingParam() {
        return this.videoFileId === null ? null : this.buildRecordedDataBroadcastingParam(this.videoFileId);
    }

    /**
     * ニコニコ実況の実況チャンネル ID を返す
     */
    protected getJikkyoChannelId(): string | null {
        // 録画再生ではライブ接続ではなく過去ログ API を使用する
        if (this.jikkyoStartAt !== null && this.jikkyoEndAt !== null) {
            return null;
        }
        return this.jikkyoChannelId;
    }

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

    /**
     * サーバーで圧縮した HLS の配信を始めてから再生する。配信は、一定間隔で保持を伝え続けないとサーバーが止める。
     * 失敗したときは理由を出し、再生は始めない。
     */
    private async startExternalHls(): Promise<void> {
        const spec = this.externalHls;
        if (spec === null) return;
        try {
            this.hlsStreamId = await this.streamApiModel.startExternalDlnaHLS(
                spec.deviceId,
                spec.itemId,
                spec.resource,
                spec.startSec,
                spec.profileId,
                spec.serviceId,
            );
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: 'サーバーでの圧縮を開始できませんでした。機器の状態や配信の設定を確認してください' });
            return;
        }
        this.hlsKeepTimerId = window.setInterval(() => {
            if (this.hlsStreamId !== null) void this.streamApiModel.keep(this.hlsStreamId).catch(err => console.error(err));
        }, NormalVideo.HLS_KEEP_INTERVAL_MS);

        // m3u8 はエンコーダの最初の出力まで存在せず、hls.js は 404 を再取得しない。配信が有効になるまで待ってから渡す
        const streamId = this.hlsStreamId;
        try {
            await this.waitForExternalHlsEnabled(streamId);
        } catch (err) {
            console.error(err);
            if (this.hlsStreamId === streamId) {
                this.snackbarState.open({ color: 'error', text: 'サーバーでの圧縮の開始を待てませんでした。機器の状態や配信の設定を確認してください' });
                await this.stopExternalHls();
            }
            return;
        }
        if (this.hlsStreamId !== streamId) return; // 待っている間に画面を離れた
        this.initVideoSetting();
    }

    private static readonly HLS_KEEP_INTERVAL_MS = 5000;
    private static readonly HLS_ENABLE_POLL_MS = 300;
    private static readonly HLS_ENABLE_LIMIT_MS = 60 * 1000;

    /** 配信が有効 (最初の出力が済んだ) になるまで待つ。停止された・時間切れなら例外 */
    private async waitForExternalHlsEnabled(streamId: number): Promise<void> {
        const startedAt = Date.now();
        while (this.hlsStreamId === streamId) {
            const info = await this.streamApiModel.getStreamInfo(true);
            if (info.items.some(item => item.streamId === streamId && item.isEnable === true)) return;
            if (Date.now() - startedAt >= NormalVideo.HLS_ENABLE_LIMIT_MS) throw new Error('StreamIsNotEnabled');
            await new Promise<void>(resolve => window.setTimeout(resolve, NormalVideo.HLS_ENABLE_POLL_MS));
        }
    }

    /** サーバーで圧縮した HLS の配信を止める */
    private async stopExternalHls(): Promise<void> {
        if (this.hlsKeepTimerId !== null) window.clearInterval(this.hlsKeepTimerId);
        this.hlsKeepTimerId = null;
        const streamId = this.hlsStreamId;
        this.hlsStreamId = null;
        if (streamId !== null) await this.streamApiModel.stop(streamId).catch(err => console.error(err));
    }

    public async beforeUnmount(): Promise<void> {
        await this.stopExternalHls();
        this.destroyNativeAudioTrackSwitch();
        super.beforeUnmount();
    }

    /**
     * 画質一覧が無い直接再生なので、再読み込みは同じ video 要素の作り直し (reloadDirectPlayback) で行う
     * @return boolean
     */
    protected canReloadDirectPlayback(): boolean {
        // サーバーで圧縮した HLS は、配信ごと作り直す必要があるため、同じ video 要素の作り直しでは再読み込みしない
        return this.containerElement !== null && this.playbackType !== 'hls';
    }

    /**
     * video 再生初期設定
     */
    protected initVideoSetting(): void {
        if (this.containerElement === null) {
            return;
        }

        if (this.playbackType === 'mpegts') {
            const support = StreamSupportUtil.checkM2TSLLSupport();
            if (support.isSupported === false) {
                this.snackbarState.open({ color: 'error', text: support.reason ?? 'MPEG-TS 再生に対応していないブラウザーです。' });
                return;
            }
        }

        if (this.playbackType === 'hls' && this.hlsStreamId === null) {
            return;
        }

        if (this.playbackType === 'mpeg2toh264') {
            const support = StreamSupportUtil.checkMpeg2ToH264Support();
            if (support.isSupported === false) {
                this.snackbarState.open({ color: 'error', text: support.reason ?? 'MPEG-2 端末変換に対応していないブラウザーです。' });
                return;
            }
        }

        DPlayerUtil.setupGlobals();

        const options: DPlayerType.Options = {
            container: this.containerElement,
            autoplay: this.playbackType !== 'normal' ? shouldAutoplayPlayback(UaUtil.isSafari(), UaUtil.isiOS()) : true,
            live: false,
            hotkey: true,
            video: {
                url: this.playbackType === 'hls' ? `./streamfiles/stream${this.hlsStreamId}.m3u8` : this.videoSrc,
                type: this.playbackType,
                ...(this.externalMenu !== null
                    ? {
                          // 設定 > 画質の一覧として出すだけの項目。どれも今の再生と同じ url / type にして、切替は下で親へ任せる
                          quality: this.externalMenu.names.map(name => ({
                              name,
                              url: this.playbackType === 'hls' ? `./streamfiles/stream${this.hlsStreamId}.m3u8` : this.videoSrc,
                              type: this.playbackType,
                          })),
                          defaultQuality: this.externalMenu.currentIndex,
                      }
                    : {}),
            },
            ...(this.playbackType === 'hls'
                ? {
                      pluginOptions: {
                          // 録画 HLS と同じ設定 (通常の HLS。先頭から再生し、保持窓の直前まで先読みする)
                          hls: {
                              lowLatencyMode: false,
                              startPosition: 0,
                              maxBufferLength: 150,
                              maxMaxBufferLength: 180,
                              maxLiveSyncPlaybackRate: 1,
                              backBufferLength: 90,
                              fragLoadingMaxRetry: 2,
                              fragLoadingRetryDelay: 200,
                              manifestLoadingMaxRetry: 2,
                              manifestLoadingRetryDelay: 200,
                          } as any,
                      },
                  }
                : {}),
            ...(this.playbackType === 'mpegts'
                ? {
                      pluginOptions: {
                          // 外部録画の mpegts (機器の TS をそのまま / サーバー圧縮の M2TS-LL) は、シークできない追従型。
                          // 録画の M2TS-LL と同じ設定にする。既定 ({}) のままだと lazyLoad が前方バッファの上限で
                          // HTTP 接続を切り、サーバー側の配信が止まって、途中で再生が固まる。
                          // 代わりに再生済み領域だけを解放し、SourceBuffer の抱え込みを防ぐ。
                          mpegts: {
                              mediaDataSource: { type: 'mpegts', isLive: true },
                              config: {
                                  isLive: true,
                                  enableWorker: true,
                                  enableStashBuffer: true,
                                  stashInitialSize: 64 * 1024,
                                  liveBufferLatencyChasing: false,
                                  autoCleanupSourceBuffer: true,
                                  autoCleanupMaxBackwardDuration: 30,
                                  autoCleanupMinBackwardDuration: 15,
                              },
                          },
                      },
                  }
                : {}),
            ...(this.playbackType === 'mpeg2toh264'
                ? {
                      pluginOptions: {
                          mpeg2toh264: {
                              // Safari では Worker 内 MediaSource が止まることがあるため、録画の Original MPEG-2 と同じくメインスレッドへ置く
                              mediaSource: UaUtil.isSafari() === true ? 'main' : 'auto',
                              passthrough: false,
                              deinterlace: supportsDeinterlace(),
                              deinterlacer: supportsDeinterlace() ? (video: HTMLVideoElement) => new Deinterlacer(video) : undefined,
                          },
                      },
                  }
                : {}),
        };

        this.createPlayer(options);
        this.hookExternalMenu();

        // ファイルを直接再生するため、動画長は video 要素のメタデータが読めるまで分からない。
        // チャプターのマーカーは DPlayer 生成時にしか渡せないので、メタデータ取得後に自前で描き足す
        this.applyChapterMarkersAfterLoad();

        // 複数音声トラックを持つファイルはブラウザ側で切り替えられる (サーバー再エンコード不要)
        if (this.playbackType === 'normal') void this.setupNativeAudioTrackSwitch();
    }

    /** 設定 > 画質で選ばれた再生方式を親へ伝える。DPlayer 自身の切替 (同じ URL の再読み込み) は行わない */
    private hookExternalMenu(): void {
        const dp = this.dp as any;
        if (this.externalMenu === null || dp === null || typeof dp.switchQuality !== 'function') return;
        const currentIndex = this.externalMenu.currentIndex;
        dp.switchQuality = (index: number | string): boolean => {
            const next = Number(index);
            if (Number.isInteger(next) && next !== currentIndex) this.$emit('externalMenuSelect', next);

            return false;
        };
    }

    /**
     * video 要素のメタデータ (動画長) が読めた時点でチャプターマーカーを描き足す
     */
    private applyChapterMarkersAfterLoad(): void {
        const dp = this.dp as any;
        if (dp === null || this.getChapters().length === 0) {
            return;
        }

        const apply = (): void => {
            const duration = dp.video?.duration;
            if (typeof duration !== 'number' || isFinite(duration) === false || duration <= 0) {
                return;
            }

            for (const chapter of this.getChapters()) {
                if (chapter.startAt < 0 || chapter.startAt >= duration) {
                    continue;
                }

                const marker = document.createElement('div');
                marker.className = 'dplayer-highlight';
                marker.style.left = `${(chapter.startAt / duration) * 100}%`;
                const label = document.createElement('span');
                label.className = 'dplayer-highlight-text';
                label.textContent = chapter.title ?? 'チャプター';
                marker.appendChild(label);
                dp.template?.playedBarWrap?.appendChild(marker);
            }
        };

        if (dp.video?.readyState >= 1) {
            apply();
        } else {
            dp.on('loadedmetadata', apply);
        }
    }

    /**
     * 複数音声トラックを持つファイルの音声切替を DPlayer の設定パネルへ組み込む
     *
     * ファイルを直接再生する場合は video 要素の audioTracks で切り替えられるため、
     * サーバー側でストリームを作り直す必要がない (切替は即座に反映される)。
     * audioTracks は Safari と一部の Chromium でのみ利用でき、
     * 使えないブラウザでは切替 UI を出さない
     */
    private async setupNativeAudioTrackSwitch(): Promise<void> {
        const video = (this.dp as any)?.video as (HTMLVideoElement & { audioTracks?: any }) | undefined;
        const audioTracks = video?.audioTracks;
        if (typeof audioTracks !== 'undefined' && audioTracks !== null && audioTracks.length >= 2) {
            const tracks: apid.VideoAudioTrack[] = [];
            let current: apid.AudioTrackSpecifier = '0';
            for (let i = 0; i < audioTracks.length; i++) {
                const track = audioTracks[i];
                tracks.push({
                    track: i.toString(10),
                    name: track.label !== '' ? track.label : i === 0 ? '主音声' : `音声 ${i + 1}`,
                    streamIndex: i,
                    isDualMono: false,
                    codec: null,
                    language: typeof track.language === 'string' && track.language !== '' ? track.language : null,
                    channels: null,
                });
                if (track.enabled === true) {
                    current = i.toString(10);
                }
            }

            this.setupAudioTrackSwitch({
                tracks: tracks,
                current: current,
                onSelect: async selected => {
                    const index = parseInt(selected, 10);
                    for (let i = 0; i < audioTracks.length; i++) {
                        audioTracks[i].enabled = i === index;
                    }
                },
            });
            return;
        }

        if (video === undefined || this.videoFileId === null) {
            return;
        }

        try {
            const tracks = await this.videoApiModel.getAudioTracks(this.videoFileId);
            if (tracks.length < 2 || tracks.some(track => track.isDualMono !== true) === true) {
                return;
            }
            if (BaseVideo.getAudioContextConstructor() === null) {
                // Web Audio が使えない環境では切替 UI を出さない
                return;
            }

            this.setupAudioTrackSwitch({
                tracks: tracks,
                current: 'main',
                onSelect: async selected => {
                    await this.selectDualMonoAudioTrack(selected);
                },
            });
        } catch (err) {
            // 音声トラック API の失敗は通常再生を妨げない
            console.error(err);
            this.destroyNativeAudioTrackSwitch();
        }
    }

}

export default toNative(NormalVideo);
</script>
