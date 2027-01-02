import { attachMediaElementLog } from '@/util/media/MediaElementLog';
import { logApp } from '@/platform/AppLog';
import { PLAYER_PLAYBACK_SPEEDS } from '@/util/PlayerPlaybackSpeeds';
import DPlayer, { DPlayerType } from 'dplayer';
import { markRaw } from 'vue';
import { Component, Vue } from 'vue-facing-decorator';
import container from '@/model/ModelContainer';
import type ICaptureApiModel from '@/model/api/captures/ICaptureApiModel';
import { CaptureServerSink } from '@/model/api/captures/CaptureServerSink';
import { ISettingStorageModel, ISettingValue } from '@/model/storage/setting/ISettingStorageModel';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import JikkyoCommentClient, { JikkyoComment } from '@/util/JikkyoCommentClient';
import { getJikkyoLiveDelayMs, isJikkyoCommentMuted } from '@/util/JikkyoLiveCommentUtil';
import JikkyoKakologClient from '@/util/JikkyoKakologClient';
import { CommentScheduler } from '@/util/CommentScheduler';
import VirtualTimeline from '@/components/video/VirtualTimeline';
import IStreamApiModel from '@/model/api/streams/IStreamApiModel';
import IVideoApiModel from '@/model/api/video/IVideoApiModel';
import IServerConfigModel from '@/model/serverConfig/IServerConfigModel';
import { DATA_BROADCASTING_VIDEO_PLACEMENT_EVENT, DataBroadcastingConnectParam } from '@/util/DataBroadcastingManager';
import {
    L_SHAPE_CROP_DIRECTION_LABELS,
    LShapeCropDirection,
    nextLShapeCropDirection,
    nextLShapeCropRatio,
    resolveLShapeCropTransform,
} from '../../../../src/util/LShapeCropUtil';
import { resolveDataBroadcastingTime } from '../../../../src/model/service/dataBroadcasting/DataBroadcastingTime';
import DPlayerEnhancer from '@/util/DPlayerEnhancer';
import { attachDPlayerSceneSearchControls } from '@/util/SceneSearchControls';
import UaUtil from '@/util/UaUtil';
import { isFeatureEnabled } from '@/util/FeatureFlags';
import { compileCommentMuteSettings, CompiledCommentMuteSettings } from '@/util/CommentMuteUtil';
import { getPlaybackOptionLabel } from '@/util/PlaybackLabelUtil';
import * as apid from '../../../../api';
import { findPlaybackUrl, requirePlaybackUrl } from '../../../../src/util/PlaybackUrlUtil';
import {
    createPlaybackQualityOptions,
    disambiguatePlaybackLabels,
    resolveQualityPanelMaxHeight,
    resolveSettingsPanelMaxHeight,
    SelectablePlaybackContainer,
} from '../../../../src/util/PlaybackQualityOptionUtil';
import { PLAYBACK_BUFFER_RECOVERY_MIN_GAP_SEC, PlaybackBufferedRange, resolvePlaybackBufferRecoveryTarget } from '../../../../src/util/PlaybackBufferRecovery';
import { resolveRecordedJikkyoPlaybackTime } from '../../../../src/util/RecordedJikkyoSync';
import { isPlaybackGenerationCurrent } from '../../../../src/util/PlaybackGenerationUtil';
import { isValidPlaybackSyncPosition } from '../../../../src/util/PlaybackSyncPositionUtil';
import { applyPlaybackSeekAction } from '../../../../src/util/PlaybackSeekIntentUtil';
import { Deinterlacer } from 'mpeg2toh264/yadif';
import {
    findCmSkipTarget,
    getCmBlocks,
    getCmHighlightRanges,
    shouldResetSkippedCmBlocksOnSeek,
} from '../../../../src/util/CmSkipUtil';
import { isCaptureShortcut, isListedVideoShortcut, VIDEO_SHORTCUTS } from '../../../../src/util/VideoShortcutUtil';
import { createCaptureFilename, getCaptureScale, CaptureCompositionMode } from '../../../../src/util/CaptureUtil';
import {
    buildCaptureProgramSnapshot,
    CaptureCommentSource,
    CaptureFrameSource,
    CaptureLayerInput,
    CaptureManager,
    CaptureOfflineInfo,
    CaptureProgramSnapshot,
    CaptureResult,
    CaptureSnapshot,
    copyCanvasLayer,
    createCaptureSnapshot,
    defaultCaptureEnvironment,
    formatCaptureSoftware,
    planCaptureLayers,
    renderCaptureCommentLayer,
    resolveRecordedCaptureTime,
    resolveCaptureOutputSettings,
} from '@/util/capture/CaptureManager';
import IChannelModel from '@/model/channels/IChannelModel';
import IRecordedApiModel from '@/model/api/recorded/IRecordedApiModel';
import IScheduleApiModel from '@/model/api/schedule/IScheduleApiModel';
import IVersionState from '@/model/state/version/IVersionState';

type QualityPlaybackSnapshot = {
    volume: number;
    muted: boolean;
    playbackRate: number;
    subtitles: boolean;
    fullscreen: boolean;
    pip: boolean;
};

type PlaybackContainer = keyof apid.PlaybackProfile['modes'];
type PlaybackQuality = DPlayerType.VideoQuality & { presetId: string; mode: number; container: SelectablePlaybackContainer };
const MPEGTS_PLAYBACK_RECOVERY_TIMEOUT_MS = 15_000;

export interface PlaybackContainerSwitchRequest {
    container: SelectablePlaybackContainer;
    mode: number;
    profileId: string;
    playPosition: number;
}

export interface ScreenshotRequest {
    video?: HTMLVideoElement;
    dataUrl?: string;
    // 合成済みの画像とメタデータ。保存・クリップボード・SNS 添付で同じ結果を使う
    capture?: () => Promise<CaptureResult>;
    filename?: string;
    claim: () => void;
}

interface CaptureRecordedRef {
    recordedId: apid.RecordedId;
    videoFileId: apid.VideoFileId;
}

/** キャプチャ要求の瞬間に固定する視聴先。非同期の番組情報取得・合成はこの値だけを使う */
interface CaptureTarget {
    readonly channelId: apid.ChannelId | null;
    readonly broadcastTimeMs: number | null;
    readonly playbackPositionSec: number | null;
    readonly recordedRef: CaptureRecordedRef | null;
    readonly offlineInfo: CaptureOfflineInfo | null;
}

export default abstract class BaseVideo extends Vue {
    /**
     * キャプチャのファイル名に使う番組名。
     * `@Prop` は `@Component` を付けた側でしか効かない (BaseVideo に付けると実行時に
     * "Class should be decorated by Component or ComponentBase" で視聴画面が描画されない) ため、宣言だけ置いて各コンポーネントで定義する。
     */
    public programName?: string;
    protected dp: DPlayer | null = null;
    protected containerElement: HTMLElement | null = null;
    private virtualTimeline: VirtualTimeline | null = null;
    private jikkyoCommentClient: JikkyoCommentClient | null = null;
    private liveJikkyoErrorShown = false;
    private jikkyoKakologClient: JikkyoKakologClient | null = null;
    private commentScheduler: CommentScheduler<JikkyoComment> | null = null;
    private commentSchedulerTimer: number | null = null;
    private commentSchedulerCleanup: (() => void) | null = null;
    private isResolvingQuality: boolean = false; // 画質切替の url 解決中か
    private pendingQualityPlaybackReady: (() => void) | null = null;
    private qualitySwitchTrace: {
        id: number;
        fromMode: number;
        targetMode: number;
        startedAt: number;
        oldVideo: HTMLVideoElement;
    } | null = null;
    private qualitySwitchTraceId = 0;
    private lastReadyQualitySwitchId: number | null = null;
    private isProgrammaticQualitySwitch: boolean = false; // 親から起こした画質切替か (ユーザー操作と区別する)
    private forceQualityReloadRequested: boolean = false; // 現在の画質を同じ画質のまま作り直す要求中か (映像停止からの復旧)
    private playbackContainer: PlaybackContainer | null = null;
    private playbackMode: number | null = null; // 再生中のサーバ mode (画質一覧が後から届いても現在位置を取り違えないため)
    private qualityPanelResizeObserver: ResizeObserver | null = null;
    private qualityPanelOpenObserver: MutationObserver | null = null;

    /**
     * 設定メニューの画質一覧へ出す配信方式。
     * 子コンポーネントは自分の再生成のたびに setPlaybackProfiles() を呼ぶため、
     * ここを prop で受けておかないと一覧が現在の方式 1 つへ縮む。
     * `@Prop` は `@Component` を付けた側でしか効かないため、宣言だけ置いて実体は各コンポーネントで定義する。
     */
    public selectablePlaybackContainers?: SelectablePlaybackContainer[];
    private pendingRecordedJikkyoPlaybackTime: number | null = null;
    private chapters: apid.VideoChapter[] = []; // 再生中ファイルのチャプター (開始位置の昇順)
    private previousCmTime: number | null = null;
    private skippedCmBlocks: number[] = [];
    private isCmAutoSkipSeeking = false;
    private cmHighlightElements: HTMLElement[] = [];
    private cmHighlightContainer: HTMLElement | null = null;
    private cmUndoTimer: number | null = null;
    private lastSkippedCm: { startAt: number; endAt: number } | null = null;
    private extraHotkeyHandler: ((e: KeyboardEvent) => void) | null = null;
    private extraHotkeyPointerHandler: ((e: PointerEvent) => void) | null = null;
    private captureSnackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    private screenshotButton: HTMLElement | null = null;
    private screenshotClickHandler: ((event: MouseEvent) => void) | null = null;
    private statisticsMenuItem: HTMLElement | null = null;
    private statisticsMenuClickHandler: ((event: MouseEvent) => void) | null = null;
    private statisticsMenuKeydownHandler: ((event: KeyboardEvent) => void) | null = null;
    private statisticsPanelCloseButton: HTMLElement | null = null;
    private statisticsPanelCloseKeydownHandler: ((event: KeyboardEvent) => void) | null = null;
    private cmSkipMenuItem: HTMLElement | null = null;
    private cmSkipMenuHandler: ((event: MouseEvent) => void) | null = null;
    // L 字の切り取り (D5): 設定メニューの項目と、映像へ当てた要素 (外すときに戻す対象)
    private lShapeCropMenuItems: HTMLElement[] = [];
    private lShapeCropTarget: HTMLElement | null = null;
    private lShapeCropMedia: HTMLElement | null = null;
    private lShapeCropPlacementHandler: (() => void) | null = null;
    private dataBroadcastingButton: HTMLButtonElement | null = null;
    // 操作バーの再読み込みボタン (DPlayer ごとに 1 個。destroyPlayer で外す)
    private playerRestartButton: HTMLElement | null = null;
    private playerRestartClickHandler: (() => void) | null = null;
    private sceneSearchControlsCleanup: (() => void) | null = null;
    protected audioContext: AudioContext | null = null;
    protected audioSource: MediaElementAudioSourceNode | null = null;
    protected audioSplitter: ChannelSplitterNode | null = null;
    protected audioMerger: ChannelMergerNode | null = null;
    private dataBroadcastingToggleHandler: (() => void) | null = null;
    private playbackBufferRecoveryCleanup: (() => void) | null = null;
    // play() を呼んだ後、まだ一度も 'playing' に到達していないか。
    // true のまま 'pause' へ落ちたら自動再生ブロックとみなす (onPlay / onPlaying / onPause で更新する)
    private autoplayCheckPending: boolean = false;
    // 画質切替などの非同期処理が、破棄後の新しい DPlayer へ作用しないための世代
    private playbackGeneration = 0;

    // ライブ配信の放送時刻 (TDT / TOT)。実況コメントの遅延補正に使う
    private broadcastTime: apid.StreamBroadcastTime | null = null;
    private broadcastTimeTimerId: number | null = null;
    private isJikkyoOnlineListenerRegistered = false;
    private compiledCommentMuteSettings: CompiledCommentMuteSettings | null = null;
    private isCommentMuteListenerRegistered = false;
    private isCommentMuteDisposed = true;
    private isBaseVideoUnmounted = false;

    /**
     * ミュート設定を初回だけ読み込み、設定変更の通知を購読する
     */
    private ensureCommentMuteSettings(): void {
        if (this.isBaseVideoUnmounted === true || this.isCommentMuteDisposed === true) return;
        if (this.isCommentMuteListenerRegistered === true) return;
        this.isCommentMuteListenerRegistered = true;
        this.refreshCommentMuteSettings();
        window.addEventListener('storage', this.onCommentMuteSettingsStorage);
        window.addEventListener('jikkyo-comment-mute-settings-updated', this.refreshCommentMuteSettings);
    }

    private refreshCommentMuteSettings(): void {
        const settings = container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue().jikkyoCommentMuteSettings;
        this.compiledCommentMuteSettings = compileCommentMuteSettings(settings);
    }
    private onCommentMuteSettingsStorage(event: StorageEvent): void {
        if (event.key === 'settings') this.refreshCommentMuteSettings();
    }

    // DPlayer が再生速度を保存する localStorage のキー。
    // 録画とライブで同じ DPlayer 設定を共有しているため、ライブ側だけ持ち込まないようにする
    private static readonly DPLAYER_SPEED_STORAGE_KEY = 'dplayer-speed';

    // 放送時刻の取り直し間隔
    private static readonly BROADCAST_TIME_INTERVAL = 15 * 1000;
    // コマ送りの 1 回あたりの移動量 (秒)。29.97fps の 1 フレーム相当
    private static readonly FRAME_STEP_SECONDS = 1 / 30;
    // 再生速度の選択肢。標準の 8 段階に微調整と高速送りを足す
    private static readonly PLAYBACK_SPEEDS = PLAYER_PLAYBACK_SPEEDS;

    public mounted(): void {
        this.containerElement = this.$refs.container as HTMLElement;

        this.initVideoSetting();
    }

    /**
     * video (DPlayer) 再生初期設定
     * サブクラスで DPlayer 生成用の Options を組み立て createPlayer() を呼び出す
     */
    protected abstract initVideoSetting(): void;

    /**
     * DPlayer インスタンスを生成し各種イベントを紐付ける
     * @param options: DPlayerType.Options
     */
    protected createPlayer(options: DPlayerType.Options): void {
        // HLS のシークでは DPlayer だけ再生成する。録画実況の取得済みコメントは
        // 再利用し、ストリーム再生成のたびに過去ログ API を再取得しない。
        this.destroyPlayer(true);

        this.applyCommonPlayerOptions(options);

        // ニコニコ実況 (NX-Jikkyo / 過去ログ API) のコメント弾幕表示設定
        const jikkyoChannelId = this.getJikkyoChannelId();
        const jikkyoKakologOption = this.getJikkyoKakologOption();
        const setting = container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue();
        const isLiveJikkyoEnabled = setting.isEnableJikkyoComment === true && jikkyoChannelId !== null;
        const isKakologEnabled = setting.isEnableJikkyoComment === true && jikkyoKakologOption !== null;
        if (isLiveJikkyoEnabled === true || isKakologEnabled === true) {
            // DPlayer (tsukumijima フォーク) の弾幕描画を有効にする
            // コメントの取得は各クライアントが行うため apiBackend はダミー
            (options as any).danmaku = {
                id: jikkyoChannelId ?? jikkyoKakologOption?.jikkyoChannelId,
                user: 'EPGStation',
                api: '',
                unlimited: true,
            };
            (options as any).apiBackend = {
                read: (opt: any) => {
                    opt.success([]);
                },
                send: (opt: any) => {
                    if (
                        this.isJikkyoCommentPostAvailable() !== true ||
                        jikkyoChannelId === null ||
                        setting.isEnableJikkyoCommentPost !== true ||
                        this.jikkyoCommentClient === null
                    ) {
                        opt.error('この視聴では実況コメントを投稿できません');
                        return;
                    }
                    this.jikkyoCommentClient.sendComment(
                        opt.data,
                        () => {
                            opt.success();
                            this.drawJikkyoComment({ ...opt.data, text: opt.data.text, userId: '自分', isSelf: true });
                        },
                        (message: string) => opt.error(message),
                    );
                },
            };
        }

        // markRaw で包まないと this.dp が Vue のリアクティブ Proxy になる。
        // DPlayer.play() の mutex 処理は `this !== instances[i]` で他インスタンスを止めるが、
        // Proxy 経由で呼ぶと this (Proxy) と instances に入っている生インスタンスが
        // 別オブジェクトになるため判定が成立し、**自分自身を pause してしまう**。
        // 再生ボタン・ホットキー・シーク後の再開が軒並み効かなくなる
        this.dp = markRaw(BaseVideo.createDPlayer(options));
        this.installPlayerRestartControl();
        // backend の生成直後に通知し、最初の EOF / fatal error を監視できるようにする。
        const backendPlayer = this.dp as any;
        if (typeof backendPlayer.initMSE === 'function') {
            const initMSE = backendPlayer.initMSE.bind(backendPlayer);
            backendPlayer.initMSE = (...args: any[]): void => {
                initMSE(...args);
                this.$emit('playbackBackendReady', backendPlayer.plugins);
            };
        }
        this.$emit('playbackBackendReady', backendPlayer.plugins);
        this.isCommentMuteDisposed = false;
        if (this.isJikkyoCommentPostAvailable() !== true || jikkyoChannelId === null || setting.isEnableJikkyoCommentPost !== true) {
            // 入力ボックスだけでなく、それを開くコントローラのボタンごと隠す (.dplayer-comment が両方を含む)
            const commentControl = this.dp.container.querySelector<HTMLElement>('.dplayer-comment');
            if (commentControl !== null) {
                commentControl.style.display = 'none';
            }
        }
        DPlayerEnhancer.guardAribb24Renderers(this.dp as any, this.dp.video);
        this.bindEvents();
        this.setupStatisticsMenu();
        this.setupCmSkipMenu();
        this.setupLShapeCrop();
        this.setupExtraHotkeys();
        this.setupCmSkipUndo();
        this.updateCmHighlights();
        this.setupScreenshotRequest();
        this.setupQualityPanelResize();

        // ストリーミング再生は video 要素が動画の一部しか持たないため、
        // DPlayer のシークバーを動画全体の時間軸で動かすアダプタを噛ませる
        if (this.isEnabledVirtualTimeline() === true) {
            this.virtualTimeline = new VirtualTimeline(this.dp, {
                getDuration: () => this.getDuration(),
                getCurrentTime: () => this.getCurrentTime(),
                isPlaybackPaused: () => this.getVirtualTimelinePaused(),
                canSeekInCurrentSource: (time: number) => this.canSeekInVirtualTimelineSource(time),
                setCurrentTime: (time: number, resume: boolean) => this.setCurrentTime(time, resume),
                onSeekStarted: () => {
                    this.beginRecordedJikkyoTransition();
                    this.$emit('playbackTransition');
                },
                onSeekCompleted: (time: number) => this.completeRecordedJikkyoSeek(time),
                getEncodedTime: () => this.getEncodedTime(),
            });
        }

        if (isLiveJikkyoEnabled || isKakologEnabled) this.startCommentScheduler(isLiveJikkyoEnabled);

        // ライブコメントまたは録画の過去ログ取得を開始する
        if (isLiveJikkyoEnabled === true && jikkyoChannelId !== null) {
            this.jikkyoCommentClient = new JikkyoCommentClient({
                serverUrl: setting.jikkyoServerUrl,
                jikkyoChannelId: jikkyoChannelId,
                onComment: comment => {
                    this.clearLiveJikkyoError();
                    this.drawJikkyoCommentWithDelay(comment);
                },
                onError: message => {
                    this.liveJikkyoErrorShown = true;
                    window.dispatchEvent(new CustomEvent('jikkyo-connection-error', { detail: message }));
                    this.$emit('jikkyoError', message);
                },
            });
            this.jikkyoCommentClient.start();
            this.startBroadcastTimePolling();
        } else if (isKakologEnabled === true && jikkyoKakologOption !== null && this.jikkyoKakologClient === null) {
            this.jikkyoKakologClient = new JikkyoKakologClient({
                ...jikkyoKakologOption,
                getCurrentTime: () => this.getJikkyoPlaybackTime(),
                onComment: comment => this.enqueueJikkyoComment(comment, 0),
                onError: message => {
                    this.$emit('jikkyoError', message);
                    // 通常の録画視聴は従来どおりプレイヤー上に知らせる (親で jikkyoError を受けていない)。
                    // オフライン再生だけはコメントタブに出すので、プレイヤー上の通知は出さない
                    if (this.shouldNoticeJikkyoError() === true) (this.dp as any)?.notice?.(message, 5000);
                },
            });
            if (this.isJikkyoOnlineListenerRegistered === false) {
                window.addEventListener('online', this.onJikkyoNetworkOnline);
                this.isJikkyoOnlineListenerRegistered = true;
            }
            void this.jikkyoKakologClient.start();
        }
    }

    /**
     * すべてのプレイヤーで共通して有効にするオプションを適用する
     * (呼び出し側が明示的に指定している場合はそちらを優先する)
     *
     * - screenshot: 現在のフレームを画像として保存する。DPlayer は canvas 経由で描画するため
     *   映像に CORS 制約があると使えないが、EPGStation は同一オリジンから配信するので問題ない
     * - pictureInPicture / airplay: DPlayer の既定でも有効だが、意図を明示するため指定する
     * - playbackSpeed: 標準の 8 段階に 0.1 刻みの微調整と 3.0 / 4.0 の高速送りを足す
     * - hotkey: 標準のキーボード操作 (再生・音量・シーク) を有効にする
     * @param options: DPlayerType.Options
     */
    private applyCommonPlayerOptions(options: DPlayerType.Options): void {
        if (typeof options.screenshot === 'undefined') {
            options.screenshot = true;
        }
        if (typeof options.pictureInPicture === 'undefined') {
            options.pictureInPicture = true;
        }
        if (typeof options.airplay === 'undefined') {
            options.airplay = true;
        }
        if (typeof options.hotkey === 'undefined') {
            options.hotkey = true;
        }
        if (typeof options.playbackSpeed === 'undefined') {
            options.playbackSpeed = BaseVideo.PLAYBACK_SPEEDS;
        }
    }

    /**
     * DPlayer のカメラボタンを SNS 添付キャプチャ要求にも利用する。
     * リスナーが claim した場合だけ標準の画像ダウンロードを抑止する。
     */
    private setupScreenshotRequest(): void {
        if (this.dp === null) return;
        const button = (this.dp as any).container?.querySelector?.('.dplayer-camera-icon') as HTMLElement | null;
        if (button === null) return;

        this.screenshotButton = button;
        this.screenshotClickHandler = (event: MouseEvent): void => {
            if (this.dp === null) return;
            const state = { claimed: false };
            // 要求の瞬間の視聴先・放送時刻・再生位置を固定する。以降の非同期処理はこの値だけを使う
            const target = this.freezeCaptureTarget();
            const request: ScreenshotRequest = {
                video: this.dp.video,
                capture: () => this.captureCompositeFrame(target),
                filename: createCaptureFilename(
                    this.programName || (this.dp as any).options?.video?.title || this.dp.container.querySelector('.dplayer-title')?.textContent || 'capture',
                    new Date(target.broadcastTimeMs ?? Date.now()),
                ).replace(/\.jpg$/i, resolveCaptureOutputSettings(container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue()).format === 'png' ? '.png' : '.jpg'),
                claim: () => {
                    state.claimed = true;
                },
            };
            this.$emit('screenshotRequest', request);
            if (state.claimed === true) {
                event.preventDefault();
                event.stopImmediatePropagation();
            } else {
                event.preventDefault();
                event.stopImmediatePropagation();
                void this.saveCompositeCapture(request, this.startCaptureClipboardWrite());
            }
        };
        // DPlayer 自身の click handler より前に claim の有無を決める。
        button.addEventListener('click', this.screenshotClickHandler, true);
    }

    /**
     * キャプチャ要求の瞬間に視聴先・放送時刻・再生位置を固定する。
     * 以降の非同期処理 (番組情報の取得・合成) はこの値だけを使うため、途中でチャンネルや番組が変わっても影響を受けない。
     * @return CaptureTarget
     */
    private freezeCaptureTarget(): CaptureTarget {
        const channelId = this.getChannelId();
        const isLive = channelId !== null;
        const offlineInfo = (this.$props as unknown as { captureOfflineInfo?: CaptureOfflineInfo | null }).captureOfflineInfo;

        return Object.freeze({
            channelId,
            broadcastTimeMs: this.broadcastTime === null ? null : this.broadcastTime.time + Date.now() - this.broadcastTime.receivedAt,
            playbackPositionSec: isLive ? null : this.getJikkyoPlaybackTime(),
            recordedRef: isLive ? null : this.readCaptureRecordedRef(),
            offlineInfo: isLive || !offlineInfo ? null : {
                ...offlineInfo,
                program: offlineInfo.program ? { ...offlineInfo.program } : null,
            },
        });
    }

    /**
     * 録画の視聴コンポーネントが持つ recordedId / videoFileId を props の実値から読む。
     * BaseVideo 自身は props を宣言しない (宣言すると基底クラスの装飾エラーで視聴画面が描画されない) ため、$props を経由する。
     * @return 録画を特定できないときは null
     */
    private readCaptureRecordedRef(): CaptureRecordedRef | null {
        const props = this.$props as unknown as Record<string, unknown>;
        const recordedId = props.recordedId;
        const videoFileId = props.videoFileId;
        if (typeof recordedId !== 'number' || typeof videoFileId !== 'number') return null;

        return { recordedId, videoFileId };
    }

    /**
     * 字幕・文字スーパー・実況コメントを映像へ合成し、KonomiTV 互換 EXIF 付きの JPEG を作る。
     * 映像・字幕・弾幕は呼び出し時点 (この関数の同期部分) で複製して固定する。番組情報は target の時刻で解決する。
     * KonomiTV: client/src/services/player/managers/CaptureManager.ts
     * @param target 要求時点で固定した視聴先
     * @return Promise<CaptureResult>
     */
    private async captureCompositeFrame(target: CaptureTarget): Promise<CaptureResult> {
        if (this.dp === null) throw new Error('Player is unavailable');
        const video = this.dp.video;
        const settings = container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue();
        const mode: CaptureCompositionMode = settings.captureCaptionMode ?? 'caption';
        const width = video.videoWidth;
        const height = video.videoHeight;
        if (!width || !height) throw new Error('Video frame is unavailable');
        const env = defaultCaptureEnvironment;

        // 映像: MPEG-2 の変換器が動いていればその時点のフレーム、無ければ video を同期的に複製する
        const deinterlacer = (this.dp as any).plugins?.mpeg2toh264?.deinterlacer;
        const useDeinterlacer = deinterlacer instanceof Deinterlacer && deinterlacer.running === true;
        const frameBitmapPromise: Promise<ImageBitmap> | null = useDeinterlacer ? deinterlacer.capture() : null;
        const frameCanvas = useDeinterlacer ? null : this.copyVideoFrame(video, width, height);

        // 字幕・文字スーパー・弾幕は、今の表示内容を複製して固定する
        const captionCanvas = (this.dp as any).plugins?.aribb24Caption?.canvas ?? this.dp.container.querySelector('canvas.dplayer-aribb24-caption');
        const superimposeCanvas =
            (this.dp as any).plugins?.aribb24Superimpose?.canvas ?? this.dp.container.querySelector('canvas.dplayer-aribb24-superimpose');
        const danmakuContainer = (this.dp as any).danmaku?.container as HTMLElement | undefined;
        const commentsVisible =
            mode === 'caption-comment' &&
            (this.dp as any).danmaku?.showing !== false &&
            danmakuContainer !== undefined &&
            this.isElementShown(danmakuContainer);
        const commentData: CaptureCommentSource[] = commentsVisible ? this.collectDanmakuComments(danmakuContainer) : [];
        const kinds = planCaptureLayers(mode, {
            caption: this.isCaptureCanvasShown(captionCanvas),
            superimpose: this.isCaptureCanvasShown(superimposeCanvas),
            comment: commentData.length > 0,
        });
        const scale = getCaptureScale(width, height, video.clientWidth, video.clientHeight);
        const layers: CaptureLayerInput[] = [];
        for (const kind of kinds) {
            try {
                const source =
                    kind === 'comment'
                        ? renderCaptureCommentLayer({
                              width,
                              height,
                              comments: commentData,
                              scale,
                              fontFamily: getComputedStyle(danmakuContainer!).fontFamily,
                              env,
                          })
                        : copyCanvasLayer(kind === 'caption' ? captionCanvas : superimposeCanvas, width, height, env);
                layers.push({ kind, source });
            } catch (err) {
                // 合成を要求したが準備できなかったレイヤーは、合成済みにせず失敗として残す
                console.warn(`${kind} レイヤーを準備できませんでした`, err);
                layers.push({ kind, source: null });
            }
        }

        const frameSource: Promise<CaptureFrameSource> = frameBitmapPromise ?? Promise.resolve(frameCanvas as HTMLCanvasElement);
        const [frame, snapshot] = await Promise.all([frameSource, this.resolveCaptureSnapshot(target)]);
        try {
            // 端末設定でサーバ保存が有効なときだけキャプチャライブラリへ送る (失敗しても撮影結果は返る)
            const sink =
                container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue().captureSaveToServer === true
                    ? new CaptureServerSink(container.get<ICaptureApiModel>('ICaptureApiModel'))
                    : null;
            const result = await new CaptureManager(env, { sink }).capture({
                frame,
                layers,
                snapshot,
                output: {
                    ...resolveCaptureOutputSettings(settings),
                    software: formatCaptureSoftware(this.getEpgstationVersion()),
                },
            });
            if (result.failedLayers.length > 0) {
                this.captureSnackbarState.open({ color: 'warning', text: '字幕・実況コメントを合成できないため、映像のみでキャプチャします。' });
            }

            return result;
        } finally {
            // デインターレース側から受け取った ImageBitmap は、ここで所有者として閉じる
            if (frameBitmapPromise !== null) (frame as ImageBitmap).close();
        }
    }

    /**
     * video の現在フレームを、要求時点の内容のまま canvas へ複製する
     * @param video 再生中の video
     * @param width 幅
     * @param height 高さ
     * @return HTMLCanvasElement
     */
    private copyVideoFrame(video: HTMLVideoElement, width: number, height: number): HTMLCanvasElement {
        const canvas = defaultCaptureEnvironment.createCanvas(width, height);
        const ctx = canvas.getContext('2d');
        if (ctx === null) throw new Error('Canvas context is unavailable');
        ctx.drawImage(video, 0, 0, width, height);

        return canvas;
    }

    /**
     * 字幕 canvas が画面に出ているか (大きさを持ち、非表示でない)
     * @param canvas 判定する canvas
     * @return boolean
     */
    private isCaptureCanvasShown(canvas: unknown): canvas is HTMLCanvasElement {
        return canvas instanceof HTMLCanvasElement && canvas.width > 0 && canvas.height > 0 && this.isElementShown(canvas);
    }

    /**
     * 要素が表示状態か (display / visibility で判定)
     * @param element 判定する要素
     * @return boolean
     */
    private isElementShown(element: HTMLElement): boolean {
        const style = getComputedStyle(element);

        return style.display !== 'none' && style.visibility !== 'hidden';
    }

    /**
     * 画面に出ている弾幕を、映像の座標系で読む
     * @param danmakuContainer 弾幕の容器
     * @return CaptureCommentSource[]
     */
    private collectDanmakuComments(danmakuContainer: HTMLElement): CaptureCommentSource[] {
        const containerRect = danmakuContainer.getBoundingClientRect();

        return Array.from(danmakuContainer.querySelectorAll<HTMLElement>('.dplayer-danmaku-item:not(.dplayer-danmaku-item--demo)')).map(node => {
            const style = getComputedStyle(node);
            const rect = node.getBoundingClientRect();

            return {
                text: node.textContent ?? '',
                left: rect.left - containerRect.left,
                top: rect.top - containerRect.top,
                color: style.color,
                fontSize: parseFloat(style.fontSize) || 20,
                strokeColor: style.webkitTextStrokeColor || 'black',
                strokeWidth: parseFloat(style.webkitTextStrokeWidth) || 1,
            };
        });
    }

    /**
     * 固定した視聴先から、キャプチャの番組情報・放送局名・撮影時刻を解決する。
     * 取得に失敗した値は null のまま返し、メタデータは仕様の sentinel で書く (撮影自体は止めない)。
     * @param target 要求時点の視聴先
     * @return Promise<CaptureSnapshot>
     */
    private async resolveCaptureSnapshot(target: CaptureTarget): Promise<CaptureSnapshot> {
        const isHalfWidth = container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue().isHalfWidthDisplayed === true;
        if (target.channelId !== null) {
            const capturedAtMs = target.broadcastTimeMs ?? Date.now();

            return createCaptureSnapshot({
                source: 'live',
                capturedAtMs,
                playbackPositionSec: null,
                program: await this.fetchLiveCaptureProgram(target.channelId, capturedAtMs, isHalfWidth),
                channelName: this.findCaptureChannelName(target.channelId, isHalfWidth),
            });
        }

        let program: CaptureProgramSnapshot | null = target.offlineInfo?.program ?? null;
        let channelName: string | null = target.offlineInfo?.channelName ?? null;
        let videoFileStartAt: number | null = target.offlineInfo?.videoFileStartAt ?? null;
        if (target.offlineInfo === null && target.recordedRef !== null) {
            const { recordedId, videoFileId } = target.recordedRef;
            try {
                const item = await container.get<IRecordedApiModel>('IRecordedApiModel').get(recordedId, isHalfWidth);
                program = buildCaptureProgramSnapshot({
                    channelId: item.channelId,
                    eventId: item.programId === undefined ? null : item.programId % 100000,
                    title: item.name,
                    description: item.description,
                    startAt: item.startAt,
                    endAt: item.endAt,
                });
                channelName = item.tsChannelName ?? item.channelName ?? null;
            } catch (err) {
                console.warn('キャプチャ用の録画番組情報を取得できませんでした', err);
            }
            try {
                videoFileStartAt = (await container.get<IVideoApiModel>('IVideoApiModel').getMetadata(videoFileId)).startAt ?? null;
            } catch (err) {
                console.warn('キャプチャ用の録画ファイル情報を取得できませんでした', err);
            }
        }

        return createCaptureSnapshot({
            source: 'recorded',
            // 録画の映像時刻は「録画ファイルの開始時刻 + 再生位置」。開始時刻が無ければ推測しない
            capturedAtMs: resolveRecordedCaptureTime(videoFileStartAt, target.playbackPositionSec),
            playbackPositionSec: target.playbackPositionSec,
            program,
            channelName,
        });
    }

    /**
     * 撮影時刻に放映中の番組を放送局ごとの放映中一覧から探す (番組 ID の下位 5 桁が event_id)
     * @param channelId 視聴中の放送局
     * @param capturedAtMs 撮影時刻 (UNIX ms)
     * @param isHalfWidth 半角表示か
     * @return Promise<CaptureProgramSnapshot | null> 見つからない・取得に失敗したときは null
     */
    private async fetchLiveCaptureProgram(channelId: apid.ChannelId, capturedAtMs: number, isHalfWidth: boolean): Promise<CaptureProgramSnapshot | null> {
        try {
            const schedules = await container.get<IScheduleApiModel>('IScheduleApiModel').getScheduleOnAir({
                isHalfWidth,
                // サーバは「現在時刻 + time」で放映中を判定するため、撮影時刻との差を渡す
                time: Math.round(capturedAtMs - Date.now()),
            });
            const program = schedules
                .find(schedule => schedule.channel.id === channelId)
                ?.programs.find(item => item.startAt <= capturedAtMs && capturedAtMs < item.endAt);
            if (program === undefined) return null;

            return buildCaptureProgramSnapshot({
                channelId,
                eventId: program.id % 100000,
                title: program.name,
                description: program.description,
                startAt: program.startAt,
                endAt: program.endAt,
            });
        } catch (err) {
            console.warn('キャプチャ用の番組情報を取得できませんでした', err);

            return null;
        }
    }

    /**
     * 放送局名を取得する (取れなければ null)
     * @param channelId 放送局 ID
     * @param isHalfWidth 半角表示か
     * @return string | null
     */
    private findCaptureChannelName(channelId: apid.ChannelId, isHalfWidth: boolean): string | null {
        return container.get<IChannelModel>('IChannelModel').findChannel(channelId, isHalfWidth)?.name ?? null;
    }

    /**
     * EPGStation のバージョン (取得済みなら)。EXIF の Software に使う
     * @return string | null
     */
    private getEpgstationVersion(): string | null {
        return container.get<IVersionState>('IVersionState').getInfo()?.version ?? null;
    }

    private startCaptureClipboardWrite(): { write: Promise<void>; resolve: (blob: Blob) => void; reject: (error: unknown) => void } | null {
        const settings = container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue();
        if (settings.captureCopyToClipboard !== true || typeof navigator.clipboard?.write !== 'function') return null;
        let resolve!: (blob: Blob) => void;
        let reject!: (error: unknown) => void;
        const pngBlob = new Promise<Blob>((res, rej) => {
            resolve = res;
            reject = rej;
        });
        try {
            // Clipboard write must start in the click/key event's synchronous user-activation window.
            const write = navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
            void write.catch(() => undefined);
            return { write, resolve, reject };
        } catch (error) {
            reject(error);
            return { write: Promise.reject(error), resolve, reject };
        }
    }

    private async saveCompositeCapture(request: ScreenshotRequest, clipboard: ReturnType<BaseVideo['startCaptureClipboardWrite']>): Promise<void> {
        try {
            const image = await request.capture?.();
            if (image === undefined) return;
            // クリップボードは PNG (Clipboard API で確実に扱える形式)。合成結果をそのまま書き出すため EXIF は入らない
            if (clipboard !== null) {
                void image.toPngBlob().then(
                    value => clipboard.resolve(value),
                    error => clipboard.reject(error),
                );
            }
            // 保存・共有は実際の画像形式に合う拡張子を使う
            const filename = (request.filename ?? 'capture.jpg').replace(/\.(?:jpe?g|png)$/i, image.mimeType === 'image/png' ? '.png' : '.jpg');
            const file = new File([image.blob], filename, { type: image.mimeType });
            // 共有シートは iOS / iPadOS だけで使う (a[download] で保存できないため)。
            // macOS の Chrome / Safari も canShare({ files }) が true を返すので、条件に含めないと PC で保存の代わりに共有シートが開く
            if (UaUtil.isiOS() === true && typeof navigator.canShare === 'function' && typeof navigator.share === 'function' && navigator.canShare({ files: [file] })) {
                await navigator.share({ files: [file], title: file.name });
            } else {
                const url = URL.createObjectURL(file);
                const link = document.createElement('a');
                link.href = url;
                link.download = file.name;
                link.click();
                URL.revokeObjectURL(url);
            }
            if (clipboard !== null) {
                try {
                    await clipboard.write;
                } catch (error) {
                    console.warn('クリップボードへのコピーに失敗しました', error);
                    this.captureSnackbarState.open({ color: 'info', text: '保存しました (クリップボードへのコピーは失敗)' });
                    return;
                }
            }
        } catch (error) {
            clipboard?.reject(error);
            console.warn('キャプチャ合成に失敗しました', error);
            this.captureSnackbarState.open({ color: 'error', text: 'キャプチャを保存できませんでした。映像や保存先を確認してください。' });
        }
    }

    /**
     * DPlayer 右側操作バーのデータ放送トグルを設定する。
     * @param visible 機能が利用可能なら true
     * @param enabled データ放送表示中なら true
     * @param onToggle トグル操作時のコールバック
     */
    public setDataBroadcastingControl(visible: boolean, enabled: boolean, onToggle: () => void): void {
        this.destroyDataBroadcastingControl();
        if (visible === false || this.dp === null) return;

        const right = (this.dp as any).container?.querySelector?.('.dplayer-icons-right') as HTMLElement | null;
        if (right === null) return;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'dplayer-icon dplayer-data-broadcasting-icon';
        button.innerHTML =
            '<span class="dplayer-icon-content" aria-hidden="true"><svg viewBox="0 0 24 24" width="100%" height="100%"><path fill="currentColor" d="M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-5v2H9v-2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2m0 2v10h16V7H4m2 2h5v2H6V9m0 4h8v2H6v-2m10-4h2v6h-2V9Z"/></svg></span>';
        this.dataBroadcastingButton = button;
        this.dataBroadcastingToggleHandler = onToggle;
        button.addEventListener('click', onToggle);
        const setting = right.querySelector('.dplayer-setting');
        right.insertBefore(button, setting);
        this.updateDataBroadcastingControl(enabled);
    }

    /**
     * データ放送トグルの表示状態を更新する。
     * @param enabled データ放送表示中なら true
     */
    public updateDataBroadcastingControl(enabled: boolean): void {
        const button = this.dataBroadcastingButton;
        if (button === null) return;
        const label = enabled === true ? 'データ放送を閉じる' : 'データ放送を表示';
        button.classList.toggle('dplayer-data-broadcasting-enabled', enabled);
        button.setAttribute('aria-pressed', `${enabled}`);
        button.setAttribute('aria-label', label);
        button.title = label;
        button.setAttribute('data-balloon-nofocus', '');
        button.setAttribute('data-balloon-pos', 'up');
    }

    private destroyDataBroadcastingControl(): void {
        if (this.dataBroadcastingButton !== null && this.dataBroadcastingToggleHandler !== null) {
            this.dataBroadcastingButton.removeEventListener('click', this.dataBroadcastingToggleHandler);
        }
        this.dataBroadcastingButton?.remove();
        this.dataBroadcastingButton = null;
        this.dataBroadcastingToggleHandler = null;
    }

    /**
     * DPlayer の設定メニューへ動画の統計情報を追加する。
     * DPlayer の標準入口は右クリックとキーボードだけなので、タッチ端末からも開けるようにする。
     */
    private setupStatisticsMenu(): void {
        this.destroyStatisticsMenu();
        const dp = this.dp as any;
        const container = dp?.container as HTMLElement | undefined;
        const panel = container?.querySelector('.dplayer-setting-origin-panel') as HTMLElement | null | undefined;
        if (container === undefined || panel === null || panel === undefined || typeof dp?.infoPanel?.show !== 'function') return;

        const item = document.createElement('div');
        item.className = 'dplayer-setting-item dplayer-setting-statistics';
        item.setAttribute('role', 'button');
        item.setAttribute('tabindex', '0');
        item.setAttribute('aria-label', '動画の統計情報');
        const label = document.createElement('span');
        label.className = 'dplayer-label';
        label.textContent = '動画の統計情報';
        item.appendChild(label);

        const showInfoPanel = (): void => {
            dp.setting?.hide?.();
            dp.infoPanel.show();
        };
        this.statisticsMenuClickHandler = (event: MouseEvent): void => {
            event.preventDefault();
            event.stopPropagation();
            showInfoPanel();
        };
        this.statisticsMenuKeydownHandler = (event: KeyboardEvent): void => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            showInfoPanel();
        };
        item.addEventListener('click', this.statisticsMenuClickHandler);
        item.addEventListener('keydown', this.statisticsMenuKeydownHandler);
        panel.appendChild(item);
        this.statisticsMenuItem = item;

        const infoPanel = container.querySelector('.dplayer-info-panel') as HTMLElement | null;
        if (infoPanel === null) return;
        // DPlayer 既定の幅 530px は iPad 縦持ちより広い。パネル内へ収める。
        infoPanel.style.boxSizing = 'border-box';
        infoPanel.style.maxWidth = 'calc(100% - 20px)';
        for (const data of Array.from(infoPanel.querySelectorAll<HTMLElement>('.dplayer-info-panel-item-data'))) {
            data.style.maxWidth = 'calc(100% - 120px)';
        }
        const close = infoPanel.querySelector('.dplayer-info-panel-close') as HTMLElement | null;
        if (close !== null) {
            // [x] は div のため、タッチ端末で押しやすい最小タップ領域を与える。
            close.style.minWidth = '32px';
            close.style.minHeight = '32px';
            close.style.padding = '8px';
            close.style.boxSizing = 'border-box';
            close.style.textAlign = 'center';
            close.style.touchAction = 'manipulation';
            close.setAttribute('role', 'button');
            close.setAttribute('tabindex', '0');
            close.setAttribute('aria-label', '統計情報を閉じる');
            this.statisticsPanelCloseButton = close;
            this.statisticsPanelCloseKeydownHandler = (event: KeyboardEvent): void => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                dp.infoPanel.hide();
            };
            close.addEventListener('keydown', this.statisticsPanelCloseKeydownHandler);
        }
    }

    /**
     * 統計情報メニューの listener と DOM を破棄する。
     */
    private destroyStatisticsMenu(): void {
        this.cmSkipMenuItem?.remove();
        this.cmSkipMenuItem = null;
        this.cmSkipMenuHandler = null;
        if (this.statisticsMenuItem !== null && this.statisticsMenuClickHandler !== null) {
            this.statisticsMenuItem.removeEventListener('click', this.statisticsMenuClickHandler);
        }
        if (this.statisticsMenuItem !== null && this.statisticsMenuKeydownHandler !== null) {
            this.statisticsMenuItem.removeEventListener('keydown', this.statisticsMenuKeydownHandler);
        }
        this.statisticsMenuItem?.remove();
        this.statisticsMenuItem = null;
        this.statisticsMenuClickHandler = null;
        this.statisticsMenuKeydownHandler = null;
        if (this.statisticsPanelCloseButton !== null && this.statisticsPanelCloseKeydownHandler !== null) {
            this.statisticsPanelCloseButton.removeEventListener('keydown', this.statisticsPanelCloseKeydownHandler);
        }
        this.statisticsPanelCloseButton = null;
        this.statisticsPanelCloseKeydownHandler = null;
    }

    /** DPlayer 設定メニューから CM 自動スキップを切り替える。 */
    private setupCmSkipMenu(): void {
        this.cmSkipMenuItem?.remove();
        const panel = (this.dp as any)?.container?.querySelector('.dplayer-setting-origin-panel') as HTMLElement | null;
        if (panel === null || panel === undefined) return;
        const item = document.createElement('div');
        item.className = 'dplayer-setting-item epgstation-cm-skip-setting';
        item.setAttribute('role', 'button');
        item.setAttribute('tabindex', '0');
        const label = document.createElement('span');
        label.className = 'dplayer-label';
        item.appendChild(label);
        const refresh = (): void => {
            const enabled = container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue().isEnableCmAutoSkip === true;
            label.textContent = `CM 自動スキップ: ${enabled ? 'オン' : 'オフ'}`;
        };
        refresh();
        this.cmSkipMenuHandler = (event: MouseEvent): void => {
            event.preventDefault();
            event.stopPropagation();
            const setting = container.get<ISettingStorageModel>('ISettingStorageModel');
            setting.tmp.isEnableCmAutoSkip = !setting.getSavedValue().isEnableCmAutoSkip;
            setting.save();
            refresh();
        };
        item.addEventListener('click', this.cmSkipMenuHandler);
        item.addEventListener('keydown', (event: KeyboardEvent) => {
            if (event.key === 'Enter' || event.key === ' ') item.click();
        });
        panel.appendChild(item);
        this.cmSkipMenuItem = item;
    }

    /**
     * L 字の切り取り (D5) の設定メニューと、映像への適用を用意する。
     * 切り取りは映像の要素だけに transform を当てる。字幕・コメントの層には触らない。
     * 既定は無効で、無効のときは映像の要素のスタイルを一切変えない (設定メニューの項目だけが増える)。
     */
    private setupLShapeCrop(): void {
        this.destroyLShapeCrop();
        const dp = this.dp as any;
        const playerContainer = dp?.container as HTMLElement | undefined;
        const panel = playerContainer?.querySelector('.dplayer-setting-origin-panel') as HTMLElement | null | undefined;
        const media = dp?.template?.videoWrapAspect as HTMLElement | undefined;
        if (playerContainer === undefined || panel === null || panel === undefined || media === undefined) return;

        const update = (patch: Partial<Pick<ISettingValue, 'isEnableLShapeCrop' | 'lShapeCropRatio' | 'lShapeCropDirection'>>): void => {
            const setting = container.get<ISettingStorageModel>('ISettingStorageModel');
            setting.resetTmpValue();
            Object.assign(setting.tmp, patch);
            setting.save();
            refresh();
            this.applyLShapeCrop();
        };
        const menuItems: { label: (saved: ISettingValue) => string; next: (saved: ISettingValue) => Partial<ISettingValue> }[] = [
            {
                label: saved => `L 字クロップ: ${saved.isEnableLShapeCrop === true ? 'オン' : 'オフ'}`,
                next: saved => ({ isEnableLShapeCrop: saved.isEnableLShapeCrop !== true }),
            },
            {
                label: saved => `切り取り量: ${Math.round(saved.lShapeCropRatio * 100)}%`,
                next: saved => ({ lShapeCropRatio: nextLShapeCropRatio(saved.lShapeCropRatio) }),
            },
            {
                label: saved => `情報帯の位置: ${L_SHAPE_CROP_DIRECTION_LABELS[saved.lShapeCropDirection as LShapeCropDirection] ?? ''}`,
                next: saved => ({ lShapeCropDirection: nextLShapeCropDirection(saved.lShapeCropDirection) }),
            },
        ];
        const refresh = (): void => {
            const saved = container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue();
            menuItems.forEach((menu, index) => {
                const item = this.lShapeCropMenuItems[index];
                const label = item?.querySelector<HTMLElement>('.dplayer-label');
                if (label) label.textContent = menu.label(saved);
            });
        };

        for (const menu of menuItems) {
            const item = document.createElement('div');
            item.className = 'dplayer-setting-item epgstation-lshape-crop-setting';
            item.setAttribute('role', 'button');
            item.setAttribute('tabindex', '0');
            const label = document.createElement('span');
            label.className = 'dplayer-label';
            item.appendChild(label);
            const activate = (event: Event): void => {
                event.preventDefault();
                event.stopPropagation();
                update(menu.next(container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue()));
            };
            item.addEventListener('click', activate);
            item.addEventListener('keydown', (event: KeyboardEvent) => {
                if (event.key === 'Enter' || event.key === ' ') activate(event);
            });
            panel.appendChild(item);
            this.lShapeCropMenuItems.push(item);
        }
        refresh();

        // 映像枠が BML ブラウザへ移った・戻った時に、切り取りを当て直す (BML 中は切り取らない)
        this.lShapeCropMedia = media;
        this.lShapeCropPlacementHandler = (): void => this.applyLShapeCrop();
        media.addEventListener(DATA_BROADCASTING_VIDEO_PLACEMENT_EVENT, this.lShapeCropPlacementHandler);
        this.applyLShapeCrop();
    }

    /** 切り取りの設定メニュー・映像への適用・イベントを外す。映像の要素は元の値へ戻す。 */
    private destroyLShapeCrop(): void {
        this.clearLShapeCropStyle();
        for (const item of this.lShapeCropMenuItems) item.remove();
        this.lShapeCropMenuItems = [];
        if (this.lShapeCropMedia !== null && this.lShapeCropPlacementHandler !== null) {
            this.lShapeCropMedia.removeEventListener(DATA_BROADCASTING_VIDEO_PLACEMENT_EVENT, this.lShapeCropPlacementHandler);
        }
        this.lShapeCropMedia = null;
        this.lShapeCropPlacementHandler = null;
    }

    /**
     * 保存されている切り取り設定を映像へ当てる。
     * 当てるのは、映像が DPlayer 内 (データ放送の BML ブラウザへ移っていない) にあり、切り取りが有効なときだけ。
     * それ以外は、前に当てた変換を外すだけにする。
     */
    private applyLShapeCrop(): void {
        const dp = this.dp as any;
        const media = this.lShapeCropMedia;
        const videoWrap = dp?.template?.videoWrap as HTMLElement | undefined;
        const video = dp?.video as HTMLElement | undefined;
        const setting = container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue();
        const transform = resolveLShapeCropTransform({
            enabled: setting.isEnableLShapeCrop === true,
            ratio: setting.lShapeCropRatio,
            direction: setting.lShapeCropDirection,
        });
        const inDPlayer = media !== null && videoWrap !== undefined && media.parentElement === videoWrap;

        // 映像を含む直下の要素 (video と、その Deinterlacer 等のラッパー)。字幕・コメントの canvas は対象外
        let target: HTMLElement | null = null;
        if (transform !== null && inDPlayer && media !== null && video !== undefined) {
            let node: HTMLElement | null = video;
            while (node !== null && node.parentElement !== media) node = node.parentElement;
            target = node;
        }

        if (target === null || media === null) {
            this.clearLShapeCropStyle();
            return;
        }
        if (this.lShapeCropTarget !== null && this.lShapeCropTarget !== target) this.clearLShapeCropStyle();
        target.style.transformOrigin = '0 0';
        target.style.transform = transform ?? '';
        media.style.overflow = 'hidden';
        this.lShapeCropTarget = target;
    }

    /** 当てた切り取りの変換を外す (映像枠の overflow も元へ戻す) */
    private clearLShapeCropStyle(): void {
        if (this.lShapeCropTarget !== null) {
            this.lShapeCropTarget.style.transform = '';
            this.lShapeCropTarget.style.transformOrigin = '';
            this.lShapeCropTarget = null;
            if (this.lShapeCropMedia !== null) this.lShapeCropMedia.style.overflow = '';
        }
    }

    /**
     * DPlayer を生成する。
     *
     * DPlayer は再生速度を localStorage (`dplayer-speed`) に保存し、次回の生成時に適用する。
     * 録画とライブで同じ localStorage を共有しているため、録画を倍速で見た後に
     * ライブ視聴を開くとライブまで倍速で始まってしまう。ライブでは
     * 生成時に速度設定を持ち込まず、ライブ中に変えた速度も保存しないようにする
     * (録画側で設定した速度はそのまま残す)
     * @param options: DPlayerType.Options
     * @return DPlayer
     */
    private static createDPlayer(options: DPlayerType.Options): DPlayer {
        if (options.live !== true) {
            return new DPlayer(options);
        }

        // 生成中だけ保存値を等速に見せ、生成後に元の値へ戻す
        const saved = localStorage.getItem(BaseVideo.DPLAYER_SPEED_STORAGE_KEY);
        localStorage.setItem(BaseVideo.DPLAYER_SPEED_STORAGE_KEY, '1');
        let player: DPlayer;
        try {
            player = new DPlayer(options);
        } finally {
            if (saved === null) {
                localStorage.removeItem(BaseVideo.DPLAYER_SPEED_STORAGE_KEY);
            } else {
                localStorage.setItem(BaseVideo.DPLAYER_SPEED_STORAGE_KEY, saved);
            }
        }

        // ライブ中に速度を変えても録画側の設定を上書きしない
        const user = (player as any).user;
        if (typeof user?.set === 'function') {
            const originalSet = user.set.bind(user);
            user.set = (key: string, value: unknown): void => {
                if (key === 'speed') {
                    user.data.speed = value;

                    return;
                }
                originalSet(key, value);
            };
        }

        return player;
    }

    /**
     * DPlayer の画質切替に非同期の url 解決処理を挟む
     *
     * HLS 配信はサーバー側でストリームセッションを作り直さないと
     * 新しい mode の m3u8 の url が決まらないため、
     * DPlayer 標準の switchQuality (url 固定) をラップして
     * 切替直前に url を解決してから元の処理へ渡す
     * @param option.resolveUrl: 切替後の video url を解決する関数 (失敗時は例外を投げる)
     * @param option.resetCurrentTime: true で切替後の再生位置を先頭に戻す (ストリームを再生位置から作り直す場合に使用)
     * @param option.onSwitched: url 解決後に呼ばれるコールバック
     */
    protected setupQualitySwitch(option: {
        container: SelectablePlaybackContainer;
        resolveUrl: (mode: number, container: SelectablePlaybackContainer, profileId?: string) => Promise<string>;
        resetCurrentTime?: boolean;
        onSwitched?: (mode: number, profileId?: string) => void;
        onPlaybackReady?: () => void;
    }): void {
        if (this.dp === null) {
            return;
        }

        const dp = this.dp as any;
        if (typeof dp.options.video.quality === 'undefined') {
            return;
        }

        const originalSwitchQuality = dp.switchQuality.bind(dp);
        let pendingSnapshot: QualityPlaybackSnapshot | null = null;
        const originalInitVideo = typeof dp.initVideo === 'function' ? dp.initVideo.bind(dp) : null;
        if (originalInitVideo !== null) {
            dp.initVideo = (video: HTMLVideoElement, type: string): void => {
                originalInitVideo(video, type);
                DPlayerEnhancer.guardAribb24Renderers(dp, video);
                const snapshot = pendingSnapshot;
                if (snapshot === null) return;

                let restored = false;
                const restore = (): void => {
                    if (restored === true) return;
                    restored = true;
                    video.removeEventListener('loadedmetadata', restore);
                    video.removeEventListener('canplay', restore);
                    try {
                        video.volume = snapshot.volume;
                    } catch (err) {
                        console.error(err);
                    }
                    try {
                        video.muted = snapshot.muted;
                    } catch (err) {
                        console.error(err);
                    }
                    try {
                        video.playbackRate = snapshot.playbackRate;
                    } catch (err) {
                        console.error(err);
                    }
                    try {
                        if (dp.subtitle !== null) snapshot.subtitles ? dp.subtitle.show() : dp.subtitle.hide();
                    } catch (err) {
                        console.error(err);
                    }
                    try {
                        const fullscreen = document.fullscreenElement === dp.container || (document as any).webkitFullscreenElement === dp.container;
                        if (snapshot.fullscreen !== fullscreen) dp.fullScreen?.toggle?.('browser');
                    } catch (err) {
                        console.error(err);
                    }
                    try {
                        const isPip = document.pictureInPictureElement === video || (video as any).webkitPresentationMode === 'picture-in-picture';
                        if (snapshot.pip === true && isPip === false) void (video as any).requestPictureInPicture?.().catch?.(() => undefined);
                    } catch (err) {
                        console.error(err);
                    }
                    pendingSnapshot = null;
                };
                video.addEventListener('loadedmetadata', restore, { once: true });
                video.addEventListener('canplay', restore, { once: true });
            };
        }
        dp.switchQuality = (index: number | string): boolean => {
            const mode = typeof index === 'string' ? parseInt(index, 10) : index;
            const quality = dp.options.video.quality;
            if (isNaN(mode) === true || typeof quality[mode] === 'undefined') {
                return false;
            }
            // 映像停止からの復旧で同じ画質を作り直す要求か (reloadCurrentQuality() が立てる)
            const forceReload = this.forceQualityReloadRequested;

            const qualityItem = quality[mode] as PlaybackQuality;
            if (qualityItem.container !== option.container) {
                this.beginRecordedJikkyoTransition();
                this.$emit('playbackTransition');
                this.$emit('playbackContainerSwitch', {
                    container: qualityItem.container,
                    mode: qualityItem.mode,
                    profileId: qualityItem.presetId,
                    playPosition: this.getCurrentTime(),
                } satisfies PlaybackContainerSwitchRequest);

                return true;
            }

            // 切替中の多重実行を防ぐ
            if (this.isResolvingQuality === true || dp.switchingQuality === true || (dp.qualityIndex === mode && forceReload === false)) {
                return false;
            }

            this.isResolvingQuality = true;
            this.beginRecordedJikkyoTransition();
            this.pendingRecordedJikkyoPlaybackTime = this.getJikkyoPlaybackTime();
            this.$emit('playbackTransition');
            // フラグは呼び出し元の同期処理の間しか立たないため、ここで捕まえて非同期処理へ持ち込む
            const isProgrammatic = this.isProgrammaticQualitySwitch;
            dp.notice(`画質を ${quality[mode].name} に切り替えています…`, -1);
            const video = dp.video as HTMLVideoElement;
            const trace = {
                id: ++this.qualitySwitchTraceId,
                fromMode: typeof dp.qualityIndex === 'number' ? dp.qualityIndex : -1,
                targetMode: mode,
                startedAt: performance.now(),
                oldVideo: video,
            };
            this.qualitySwitchTrace = trace;
            BaseVideo.logQualitySwitchTrace('start', trace, {
                oldVideo: BaseVideo.getVideoTransitionState(video),
            });
            pendingSnapshot = {
                volume: video.volume,
                muted: video.muted,
                playbackRate: video.playbackRate,
                subtitles: this.isShowingSubtitle(),
                fullscreen: document.fullscreenElement === dp.container || (document as any).webkitFullscreenElement === dp.container,
                pip: document.pictureInPictureElement === video || (video as any).webkitPresentationMode === 'picture-in-picture',
            };

            const targetGeneration = this.playbackGeneration;
            const targetPlayer = this.dp;
            (async (): Promise<void> => {
                const serverMode = qualityItem.mode;
                try {
                    const resolvedUrl = await option.resolveUrl(serverMode, qualityItem.container, qualityItem.presetId);
                    quality[mode].url = requirePlaybackUrl(resolvedUrl, `quality switch mode=${serverMode}`);
                } catch (err) {
                    console.error(err);
                    if (!isPlaybackGenerationCurrent(targetGeneration, this.playbackGeneration) || this.dp !== targetPlayer) return;
                    BaseVideo.logQualitySwitchTrace('failed', trace, {
                        elapsedMs: Math.round(performance.now() - trace.startedAt),
                        reason: err instanceof Error ? err.message : String(err),
                        oldVideo: BaseVideo.getVideoTransitionState(trace.oldVideo),
                    });
                    if (isPlaybackGenerationCurrent(targetGeneration, this.playbackGeneration) && this.dp === targetPlayer && this.qualitySwitchTrace?.id === trace.id) {
                        this.qualitySwitchTrace = null;
                    }
                    pendingSnapshot = null;
                    this.pendingRecordedJikkyoPlaybackTime = null;
                    this.isResolvingQuality = false;
                    this.completeRecordedJikkyoSeek();
                    dp.notice('画質の切り替えに失敗しました', 3000);
                    // 自動 fallback 中なら親へ失敗を返し、さらに低い次候補を試せるようにする。
                    if (isProgrammatic === true) this.$emit('error', err);

                    return;
                }

                // 切替処理中に破棄された場合は何もしない
                if (this.dp === null || this.dp !== targetPlayer || isPlaybackGenerationCurrent(targetGeneration, this.playbackGeneration) === false) {
                    BaseVideo.logQualitySwitchTrace('aborted', trace, {
                        elapsedMs: Math.round(performance.now() - trace.startedAt),
                    });
                    return;
                }

                this.isResolvingQuality = false;

                if (this.dp !== targetPlayer || isPlaybackGenerationCurrent(targetGeneration, this.playbackGeneration) === false) return;

                BaseVideo.logQualitySwitchTrace('url-resolved', trace, {
                    elapsedMs: Math.round(performance.now() - trace.startedAt),
                    serverMode,
                    oldVideo: BaseVideo.getVideoTransitionState(trace.oldVideo),
                });

                if (typeof option.onSwitched !== 'undefined') {
                    option.onSwitched(serverMode, qualityItem.presetId);
                }

                // DPlayer の一部経路は options.video.url を再参照するため、
                // 切替対象へ解決した URL を quality だけでなく現在値にも同期する。
                dp.options.video.url = quality[mode].url;

                // プレイヤーの設定メニューから切り替えた場合だけ親へ知らせる
                // (親が持つ自動画質の fallback がユーザーの選択を上書きしないようにするため)。
                // 親が起こした切替 (自動 fallback) で通知すると、親が「ユーザーが選んだ」と誤認して
                // 2 回目以降の fallback が止まる
                if (isProgrammatic === false) {
                    this.$emit('qualitySwitched', qualityItem.presetId);
                }

                if (typeof option.onPlaybackReady !== 'undefined') {
                    // originalSwitchQuality() が同期的に canplay を発火する実装でも、
                    // 旧プレイヤーの後始末を取りこぼさないよう先に登録する。
                    this.pendingQualityPlaybackReady = option.onPlaybackReady;
                }

                DPlayerEnhancer.ensureSpeedCurrent(dp);
                BaseVideo.logQualitySwitchTrace('player-switch-requested', trace, {
                    elapsedMs: Math.round(performance.now() - trace.startedAt),
                    oldVideo: BaseVideo.getVideoTransitionState(trace.oldVideo),
                });
                // DPlayer の switchQuality は現在の qualityIndex と同じ値を無視するため、作り直しでは一時的に外す
                if (forceReload === true) dp.qualityIndex = -1;
                if (option.resetCurrentTime === true) {
                    // ストリームを再生位置から作り直しているため切替前の再生位置への seek を抑止し、
                    // 先頭 (= 切替前の再生位置) から再生させる
                    const isLive = dp.options.live;
                    dp.options.live = true;
                    originalSwitchQuality(mode);
                    dp.options.live = isLive;
                    dp.prevVideoCurrentTime = 0;
                    // **canplay 時にも live=true で実行させる**。DPlayer の qualityCanplayHandler は canplay の時点で
                    // `!options.live && video.currentTime !== prevVideoCurrentTime` なら seek(prev) して戻る。
                    // 上で live を戻した後に評価されるため、新しい video の currentTime が 0 でない (mpegts.js の
                    // 先頭 PTS ぶん 0.06 秒など) と seek(0) が VirtualTimeline に「ストリーム範囲外」と判定され、
                    // 同じ ss でストリームが二重に作り直されて再生が止まる (実測: 録画 M2TS-LL の再読み込みで ss 要求が 2 本、t=0 / paused)
                    const handler = dp.qualityCanplayHandler;
                    if (dp.prevVideo !== null && typeof handler === 'function' && typeof dp.off === 'function') {
                        dp.off('canplay', handler);
                        const wrapped = (): void => {
                            const wasLive = dp.options.live;
                            dp.options.live = true;
                            try {
                                handler();
                            } finally {
                                dp.options.live = wasLive;
                            }
                        };
                        dp.qualityCanplayHandler = wrapped;
                        dp.on('canplay', wrapped);
                    }
                } else {
                    originalSwitchQuality(mode);
                }

                // 選択中の表示は DPlayer 任せにしない。
                // DPlayer は生成時に集めた要素だけを見て書き換えるため、
                // playback-options が間に合わず作り直した項目では選択状態が更新されない
                this.markCurrentQuality(mode);
            })();
            return true;
        };
    }

    /** 画質切替中の旧 video / 新 video の状態を Playwright から確認できる形で残す。 */
    private static logQualitySwitchTrace(phase: string, trace: { id: number; fromMode: number; targetMode: number; startedAt: number }, data: Record<string, unknown> = {}): void {
        console.debug('[EPGStation][quality-switch]', phase, {
            id: trace.id,
            fromMode: trace.fromMode,
            targetMode: trace.targetMode,
            ...data,
        });
    }

    /** video が切替中も画面へ表示されているかを測る。 */
    private static getVideoTransitionState(video: HTMLVideoElement): Record<string, unknown> {
        try {
            const rect = video.getBoundingClientRect();
            const style = window.getComputedStyle(video);

            return {
                connected: video.isConnected,
                visible: rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0',
                width: Math.round(rect.width),
                height: Math.round(rect.height),
                readyState: video.readyState,
                paused: video.paused,
                currentTime: Number.isFinite(video.currentTime) ? video.currentTime : null,
            };
        } catch (err) {
            return { readable: false, reason: err instanceof Error ? err.message : String(err) };
        }
    }

    /**
     * プレイヤー内の再生画質メニューから既存の DPlayer 切替経路を呼ぶ。
     * @param presetId プリセット識別子
     */
    public switchQuality(presetId: string): void {
        if (this.dp === null) return;
        const quality = ((this.dp as any).options?.video?.quality ?? []) as PlaybackQuality[];
        const index = quality.findIndex(item => item.presetId === presetId && item.container === this.playbackContainer);
        if (index < 0) return;

        // 親から起こした切替は「ユーザーの選択」ではないので通知しない
        this.isProgrammaticQualitySwitch = true;
        try {
            (this.dp as any).switchQuality(index);
        } finally {
            this.isProgrammaticQualitySwitch = false;
        }
    }

    /**
     * 現在選択中の画質を、同じ画質・同じ方式のまま作り直す (映像が固まったときの復旧用)。
     * 画質は変えず、画質切替と同じ経路で URL を解決し直して DPlayer の media backend を作り直す。
     * 利用者の選択ではないため、画質切替の通知は親へ送らない。
     * @return boolean 作り直しを要求できたか (画質一覧が無い映像や未生成のプレイヤーは false)
     */
    public reloadCurrentQuality(): boolean {
        if (this.dp === null) return false;

        const dp = this.dp as any;
        const index = dp.qualityIndex;
        if (typeof index !== 'number' || index < 0 || Array.isArray(dp.options?.video?.quality) === false) return false;
        // 同じ方式の作り直しだけを行う。一覧の現在位置が別方式を指していたら配信方式ごと切り替わるため実行しない
        const item = dp.options.video.quality[index] as PlaybackQuality | undefined;
        if (typeof this.playbackContainer === 'string' && typeof item?.container === 'string' && item.container !== this.playbackContainer) {
            console.error('[EPGStation][playback] reload skipped: quality index points to another container');

            return false;
        }

        this.isProgrammaticQualitySwitch = true;
        this.forceQualityReloadRequested = true;
        try {
            return dp.switchQuality(index) === true;
        } finally {
            this.forceQualityReloadRequested = false;
            this.isProgrammaticQualitySwitch = false;
        }
    }

    /**
     * 画質一覧が無い直接再生 (NormalVideo) で、同じ video 要素の再初期化を許可するか。
     * 既定は false。許可する映像だけが reloadDirectPlayback() を実行する。
     * @return boolean
     */
    protected canReloadDirectPlayback(): boolean {
        return false;
    }

    /**
     * 直接再生の作り直しで再生位置と一時停止を引き継ぐか。ライブは新しい配信の先頭から再生する。
     * @return boolean
     */
    protected shouldRestoreDirectPosition(): boolean {
        return true;
    }

    /**
     * 画質一覧が無い直接再生を、再生位置・一時停止・音量・ミュート・再生速度を保って作り直す。
     * 再生位置は HTMLVideoElement のローカル時間 (currentTime) を使う。全体時間軸 (VirtualTimeline) は持たない映像だけが対象。
     * 完了 (loadedmetadata)・失敗・タイムアウトのいずれかで解決する。古い個体へは何もしない。
     * @return Promise<boolean> 作り直しを完了したら true
     */
    public reloadDirectPlayback(): Promise<boolean> {
        const current = this.dp as any;
        const before = current?.video as HTMLVideoElement | undefined;
        if (this.dp === null || before === undefined || this.canReloadDirectPlayback() === false) return Promise.resolve(false);

        const restore = this.shouldRestoreDirectPosition();
        // 前回の作り直しが失敗した映像は設定を引き継いでいないことがあるので、成功するまで最初の値を使う
        const settings = this.pendingDirectSettings ?? { volume: before.volume, muted: before.muted, playbackRate: before.playbackRate };
        this.pendingDirectSettings = settings;
        const snapshot = {
            position: restore && Number.isFinite(before.currentTime) && before.currentTime > 0 ? before.currentTime : 0,
            paused: restore && before.paused,
        };
        const applySettings = (video: HTMLVideoElement): void => {
            video.volume = settings.volume;
            video.muted = settings.muted;
            video.playbackRate = settings.playbackRate;
        };

        return new Promise<boolean>(resolve => {
            this.destroyPlayer(true);
            this.initVideoSetting();
            const target = this.dp;
            const next = (target as any)?.video as HTMLVideoElement | undefined;
            if (target === null || next === undefined) {
                resolve(false);
                return;
            }

            // 自動再生の可否はミュートで決まるため、読み込みを待たずに反映する
            applySettings(next);
            let timer: number | undefined;
            const finish = (ok: boolean): void => {
                if (timer !== undefined) window.clearTimeout(timer);
                next.removeEventListener('loadedmetadata', onMetadata);
                next.removeEventListener('error', onError);
                resolve(ok);
            };
            const onMetadata = (): void => {
                // 読み込み中にさらに作り直されていたら、新しい個体を触らない
                if (this.dp !== target) {
                    finish(false);
                    return;
                }
                applySettings(next);
                this.pendingDirectSettings = null;
                if (snapshot.position > 0) next.currentTime = snapshot.position;
                if (snapshot.paused === true) next.pause();
                finish(true);
            };
            const onError = (): void => finish(false);
            timer = window.setTimeout(() => finish(false), BaseVideo.DIRECT_RELOAD_TIMEOUT_MS);
            next.addEventListener('loadedmetadata', onMetadata);
            next.addEventListener('error', onError);
        });
    }

    private static readonly DIRECT_RELOAD_TIMEOUT_MS = 15_000;
    private pendingDirectSettings: { volume: number; muted: boolean; playbackRate: number } | null = null;

    /**
     * 利用者の操作によらず再生を再開する。ブラウザーに拒否されたら再生ボタンの操作を案内する。
     * DPlayer.play() は拒否を握りつぶすため、video.play() の結果を直接見る。
     * @return Promise<boolean> 自動再生を拒否されたら false
     */
    public async resumeAutomatically(): Promise<boolean> {
        const dp = this.dp as any;
        if (dp === null) return true;
        const video = dp.video as HTMLVideoElement;
        try {
            await video.play();
        } catch (err) {
            if (this.dp !== dp || dp.video !== video || (err as { name?: string } | null)?.name !== 'NotAllowedError') return true;
            dp.pause(true);
            dp.notice?.('自動再生がブロックされました。再生ボタンを押してください', 6000);

            return false;
        }
        if (this.dp === dp && dp.video === video && video.paused === false) dp.play(true);

        return true;
    }

    /** 操作バーの再読み込みボタンを DPlayer の右アイコン先頭へ 1 つだけ置く (既存があれば再利用する) */
    private installPlayerRestartControl(): void {
        const dp = this.dp as any;
        const right = dp?.container?.querySelector?.('.dplayer-icons-right') as HTMLElement | null | undefined;
        if (right === null || right === undefined) return;

        const existing = right.querySelector<HTMLElement>(`.${BaseVideo.PLAYER_RESTART_CLASS}`);
        if (existing !== null) {
            this.playerRestartButton = existing;
            return;
        }
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `dplayer-icon ${BaseVideo.PLAYER_RESTART_CLASS}`;
        button.innerHTML =
            '<span class="dplayer-icon-content" aria-hidden="true"><svg viewBox="0 0 24 24" width="100%" height="100%"><path fill="currentColor" d="M12 5V2L7 6l5 4V7a5 5 0 1 1-5 5H5a7 7 0 1 0 7-7z"/></svg></span>';
        button.setAttribute('aria-label', '再読み込み');
        button.title = '再読み込み';
        button.setAttribute('data-balloon-nofocus', '');
        button.setAttribute('data-balloon-pos', 'up');
        // 押下は映像コンポーネントの外 (VideoContainer) で扱うため、バブリングする事象として知らせる
        this.playerRestartClickHandler = (): void => {
            button.dispatchEvent(new CustomEvent(BaseVideo.PLAYER_RESTART_EVENT, { bubbles: true }));
        };
        button.addEventListener('click', this.playerRestartClickHandler);
        right.insertBefore(button, right.firstChild);
        this.playerRestartButton = button;
    }

    /** 再読み込みボタンのリスナーを外して要素を取り除く。無ければ何もしない */
    private destroyPlayerRestartControl(): void {
        const button = this.playerRestartButton;
        if (button !== null && this.playerRestartClickHandler !== null) {
            button.removeEventListener('click', this.playerRestartClickHandler);
        }
        button?.remove();
        this.playerRestartButton = null;
        this.playerRestartClickHandler = null;
    }

    /** 再読み込みボタンの DOM クラス名 (1 インスタンス 1 個の判定にも使う) */
    public static readonly PLAYER_RESTART_CLASS = 'dplayer-player-restart-icon';
    /** 再読み込みボタン押下を映像の外へ知らせるイベント名 (bubbles) */
    public static readonly PLAYER_RESTART_EVENT = 'epgstation-player-restart';

    /** 現在の画質切替世代。完了または失敗した場合は null。 */
    public getActiveQualitySwitchId(): number | null {
        return this.qualitySwitchTrace?.id ?? null;
    }

    /** 対象の画質切替が新 video の canplay に到達したか。 */
    public isQualitySwitchReady(id: number): boolean {
        return this.lastReadyQualitySwitchId === id;
    }

    /** 対象世代の切替が停止した場合、旧 DPlayer を破棄し新しく作り直す。 */
    public cancelQualitySwitch(id: number, preserveSettings = false): boolean {
        if (this.qualitySwitchTrace?.id !== id || this.dp === null) return false;
        const video = this.qualitySwitchTrace.oldVideo;
        const snapshot = preserveSettings ? { volume: video.volume, muted: video.muted, playbackRate: video.playbackRate, subtitles: this.isShowingSubtitle() } : null;
        this.destroyPlayer(true);
        this.initVideoSetting();
        const restored = this.dp as DPlayer | null;
        if (snapshot !== null && restored !== null) {
            restored.video.volume = snapshot.volume;
            restored.video.muted = snapshot.muted;
            restored.video.playbackRate = snapshot.playbackRate;
            if (restored.subtitle !== null) snapshot.subtitles ? restored.subtitle.show() : restored.subtitle.hide();
        }
        return true;
    }

    /**
     * DPlayer の video 要素を指定 URL へ切り替える。
     * DPlayer の内部 options にも URL を同期し、後続の quality 更新で空の video.src を採用しないようにする
     * @param video: DPlayer の切替先 video 情報
     * @param preserveCurrentTime: true なら DPlayer が切替前の位置と再生速度を復元する
     */
    protected switchVideo(video: { url: string; type?: DPlayerType.VideoType | string }, preserveCurrentTime: boolean = false): void {
        if (this.dp === null) return;

        const url = requirePlaybackUrl(video.url, 'DPlayer switchVideo');
        const dp = this.dp as any;
        dp.options.video.url = url;
        dp.switchVideo({ ...video, url }, false, preserveCurrentTime);
    }

    /**
     * mpegts.js の再接続後に、再生位置が新しいバッファより手前で止まる状態を復帰する。
     * 初回生成時は mpegts.js の StartupStallJumper に任せ、ここでは initVideo() による
     * シーク・画質切替・音声再接続だけを対象にする。
     */
    protected setupMpegtsPlaybackRecovery(): void {
        if (this.dp === null) return;

        const dp = this.dp as any;
        if (typeof dp.initVideo !== 'function') return;

        const originalInitVideo = dp.initVideo.bind(dp);
        dp.initVideo = (video: HTMLVideoElement, type: string): void => {
            originalInitVideo(video, type);
            if (type === 'mpegts') this.armMpegtsPlaybackRecovery(video);
        };
    }

    /** mpegts.js の再接続後にだけ、進展のない video をバッファ先頭へ寄せる。 */
    private armMpegtsPlaybackRecovery(video: HTMLVideoElement): void {
        this.clearPlaybackBufferRecovery();
        if (this.dp === null) return;

        const startedAt = performance.now();
        let lastCurrentTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
        let lastProgressAt = startedAt;
        let timerId: ReturnType<typeof setTimeout> | undefined;
        let finished = false;

        const cleanup = (): void => {
            if (finished === true) return;
            finished = true;
            if (typeof timerId !== 'undefined') clearTimeout(timerId);
            video.removeEventListener('progress', check);
            video.removeEventListener('loadeddata', check);
            video.removeEventListener('canplay', check);
            video.removeEventListener('playing', check);
            if (this.playbackBufferRecoveryCleanup === cleanup) this.playbackBufferRecoveryCleanup = null;
        };

        const check = (): void => {
            if (finished === true || this.dp === null || this.dp.video !== video) {
                cleanup();
                return;
            }

            const now = performance.now();
            const currentTime = video.currentTime;
            if (Number.isFinite(currentTime) && currentTime > lastCurrentTime + PLAYBACK_BUFFER_RECOVERY_MIN_GAP_SEC) {
                lastCurrentTime = currentTime;
                lastProgressAt = now;
            }

            const buffered: PlaybackBufferedRange[] = [];
            try {
                for (let i = 0; i < video.buffered.length; i++) {
                    buffered.push({ start: video.buffered.start(i), end: video.buffered.end(i) });
                }
            } catch {
                // SourceBuffer 更新中は TimeRanges が一時的に読めないことがある。次のイベントで再試行する。
            }

            const target = resolvePlaybackBufferRecoveryTarget(currentTime, buffered, video.readyState, now - lastProgressAt);
            if (target !== null && isValidPlaybackSyncPosition(target)) {
                const wasPaused = video.paused;
                try {
                    video.currentTime = target;
                } catch {
                    if (now - startedAt < MPEGTS_PLAYBACK_RECOVERY_TIMEOUT_MS) timerId = setTimeout(check, 250);
                    return;
                }
                console.debug('[EPGStation][playback-recovery] seek to buffered start', {
                    currentTime,
                    target,
                    readyState: video.readyState,
                    stalledMs: Math.round(now - lastProgressAt),
                });
                cleanup();
                if (wasPaused === false) void this.play().catch(() => undefined);
                return;
            }

            if (now - startedAt < MPEGTS_PLAYBACK_RECOVERY_TIMEOUT_MS) {
                timerId = setTimeout(check, 250);
            } else {
                cleanup();
            }
        };

        this.playbackBufferRecoveryCleanup = cleanup;
        video.addEventListener('progress', check);
        video.addEventListener('loadeddata', check);
        video.addEventListener('canplay', check);
        video.addEventListener('playing', check);
        check();
    }

    /** 保持中の再生位置復帰監視を停止する。 */
    private clearPlaybackBufferRecovery(): void {
        this.playbackBufferRecoveryCleanup?.();
        this.playbackBufferRecoveryCleanup = null;
    }

    /**
     * playback-options API のプリセットを DPlayer の quality へ反映する。
     * 表示名はダイアログ側の画質一覧 (PlaybackQualityList) と同じ PlaybackLabelUtil で生成し、表記を揃える
     * @param profiles API が返した再生プロファイル
     * @param container 実際の再生コンテナ
     * @param selectedId 初期選択するプリセット識別子
     * @param source 元映像の特性 (無ければ HDR バッジ等は付かないが名前生成に問題は無い)
     * @param selectableContainers 一覧へ出す配信方式。省略時は前回の指定を引き継ぐ (子コンポーネントからの呼び出しで単一方式へ戻さないため)
     */
    public setPlaybackProfiles(
        profiles: apid.PlaybackProfile[],
        container: PlaybackContainer,
        selectedId = 'auto',
        source?: apid.SourceCapabilities,
        selectableContainers?: SelectablePlaybackContainer[],
        currentMode?: number,
    ): void {
        // 一覧がまだ空でも、呼び出し元が知っている現在の mode は覚えておく (一覧は後から届く)
        if (typeof currentMode === 'number') this.playbackMode = currentMode;
        if (this.dp === null || profiles.length === 0) return;
        const dp = this.dp as any;
        this.playbackContainer = container;
        const fromProp = this.selectablePlaybackContainers ?? [];
        const containers =
            typeof selectableContainers !== 'undefined' && selectableContainers.length > 0
                ? selectableContainers
                : fromProp.length > 0
                  ? fromProp
                  : [container as SelectablePlaybackContainer];
        const oldQuality = (dp.options?.video?.quality ?? []) as PlaybackQuality[];
        const currentQualityIndex = typeof dp.qualityIndex === 'number' ? dp.qualityIndex : 0;
        const current = findPlaybackUrl(dp.options?.video?.url, oldQuality[currentQualityIndex]?.url, dp.video?.currentSrc, dp.video?.src);
        if (current === null) {
            console.error('[EPGStation][playback-url] quality list update skipped: current URL is empty');

            return;
        }
        const type = oldQuality[0]?.type ?? dp.options?.video?.type ?? 'normal';
        // quality 配列の添字は mode ではないため、現在の項目が持つサーバ mode を使う (初回は未設定なので selectedId 側で引き当てる)
        const oldItem = oldQuality[currentQualityIndex];
        const resolvedMode =
            typeof currentMode === 'number'
                ? currentMode
                : oldItem?.container === container && typeof oldItem?.mode === 'number'
                  ? oldItem.mode
                  : (this.playbackMode ?? -1);
        const qualityOptions = createPlaybackQualityOptions(profiles, containers, container as SelectablePlaybackContainer, resolvedMode, selectedId);
        // 同じ role の HEVC 版 / AVC 版など、表示名が衝突するものだけコーデック名で区別する
        const names = disambiguatePlaybackLabels(
            qualityOptions.options.map(option => getPlaybackOptionLabel(option.profile, option.container, source)),
            qualityOptions.options.map(option => option.profile),
        );
        const qualities: PlaybackQuality[] = qualityOptions.options.map((option, index) => ({
            name: names[index],
            url: current,
            type,
            presetId: option.profile.id,
            mode: option.mode,
            container: option.container,
        }));
        if (qualities.length === 0) return;
        dp.options.video.quality = qualities;
        dp.options.video.url = current;
        const selected = qualityOptions.currentIndex;
        if (selected >= 0) {
            dp.options.video.defaultQuality = selected;
            dp.qualityIndex = selected;
        }
        this.refreshQualityMenu();
    }

    /**
     * 設定 > 画質の「選択中」表示を index に合わせる
     * @param index: number `options.video.quality` の添字
     */
    private markCurrentQuality(index: number): void {
        if (this.dp === null) return;

        const dp = this.dp as any;
        const container = dp.container as HTMLElement | undefined;
        if (typeof container === 'undefined') return;

        const items = Array.from(container.querySelectorAll('.dplayer-setting-quality-item'));
        for (const item of items) {
            item.classList.toggle('dplayer-setting-quality-current', item.getAttribute('data-index') === `${index}`);
        }

        const quality = (dp.options?.video?.quality ?? []) as PlaybackQuality[];
        const currentLabel = container.querySelector('.dplayer-setting-quality .dplayer-label-value');
        if (currentLabel !== null && typeof quality[index] !== 'undefined') currentLabel.textContent = quality[index].name;
    }

    /**
     * DPlayer の設定 > 画質パネルを `options.video.quality` から作り直す
     *
     * DPlayer は**生成時に一度だけ**設定メニューの DOM を組み立てるため、
     * `options.video.quality` を後から差し替えても画面の一覧は古いまま残る。
     * playback-options API は録画ファイルの解析を伴い応答まで数十秒かかることがあり、
     * プレイヤー生成に間に合わないので、届いた時点でここから作り直す
     */
    private refreshQualityMenu(): void {
        if (this.dp === null) return;

        const dp = this.dp as any;
        const container = dp.container as HTMLElement | undefined;
        const panel = container?.querySelector('.dplayer-setting-quality-panel') as HTMLElement | null | undefined;
        if (typeof container === 'undefined' || panel === null || typeof panel === 'undefined') return;

        const quality = (dp.options?.video?.quality ?? []) as PlaybackQuality[];
        const currentIndex = typeof dp.qualityIndex === 'number' ? dp.qualityIndex : 0;

        // ヘッダー (戻るボタン) は DPlayer 側のハンドラが付いているため残し、項目だけ作り直す。
        // 選択中を示すチェックアイコンは DPlayer のスタイルに合わせたいので既存の項目から借りる
        const existing = Array.from(panel.querySelectorAll('.dplayer-setting-quality-item'));
        const toggleTemplate = existing[0]?.querySelector('.dplayer-toggle')?.innerHTML ?? '';
        for (const item of existing) {
            item.remove();
        }

        quality.forEach((item, index) => {
            const element = document.createElement('div');
            element.className = `dplayer-setting-quality-item${index === currentIndex ? ' dplayer-setting-quality-current' : ''}`;
            element.dataset.index = `${index}`;
            element.dataset.profileId = item.presetId;
            element.dataset.container = item.container;
            element.dataset.mode = `${item.mode}`;
            const toggle = document.createElement('div');
            toggle.className = 'dplayer-toggle';
            toggle.innerHTML = toggleTemplate;
            const label = document.createElement('span');
            label.className = 'dplayer-label';
            label.textContent = item.name;
            label.style.whiteSpace = 'normal';
            label.style.overflowWrap = 'anywhere';
            label.style.paddingRight = '24px';
            element.appendChild(toggle);
            element.appendChild(label);
            // 差し替えた項目には DPlayer のハンドラが付かないため自前で繋ぐ。
            // switchQuality は setupQualitySwitch でラップ済みのものを実行時に引く
            element.addEventListener('click', () => {
                dp.switchQuality(index);
            });
            panel.appendChild(element);
        });

        // DPlayer の switchQuality は「生成時に集めた」 template.qualityItem を回して
        // 選択中の項目と表示中の画質名を書き換える。差し替えた要素へ繋ぎ直さないと
        // 切替自体は成功しても選択状態とラベルが古いまま残る
        if (typeof dp.template !== 'undefined') {
            dp.template.qualityItem = Array.from(panel.querySelectorAll('.dplayer-setting-quality-item'));
        }

        const currentLabel = container.querySelector('.dplayer-setting-quality .dplayer-label-value');
        if (currentLabel !== null) currentLabel.textContent = quality[currentIndex]?.name ?? '';
        this.applyQualityPanelSize(panel, container);
    }

    /**
     * 画質メニューが画面外へはみ出さない大きさへ収める。
     * パネルはコントローラから上へ開くため、上限はビューポートではなく
     * **プレイヤーの高さ**でも抑える必要がある (狭い端末で上の項目が画面外に出て押せなくなる)。
     * @param panel 画質メニューのパネル
     * @param container DPlayer のルート要素
     */
    /**
     * プレイヤーの大きさが変わったら画質メニューの上限も取り直す。
     * 端末の回転・全画面・「映像を小さくする」トグルでプレイヤー高が変わるため、
     * 一覧を作った時点の値のまま放置すると再びはみ出す
     */
    private setupQualityPanelResize(): void {
        const dp = this.dp as any;
        const container = dp?.container as HTMLElement | undefined;
        if (typeof container === 'undefined' || typeof ResizeObserver === 'undefined') return;

        this.qualityPanelResizeObserver?.disconnect();
        const observer = new ResizeObserver(() => {
            const panel = container.querySelector('.dplayer-setting-quality-panel') as HTMLElement | null;
            if (panel !== null) this.applyQualityPanelSize(panel, container);
            this.applySettingsPanelSize(container);
        });
        observer.observe(container);
        this.qualityPanelResizeObserver = observer;

        this.setupQualityPanelOpenHook(container);
    }

    /**
     * 画質メニューを開いた瞬間に高さを取り直す。
     *
     * 高さを決められるのは「パネルが開いてレイアウトが確定した後」だけで、
     * 一覧を作った時点 (`setPlaybackProfiles()`) やプレイヤーのリサイズ時に計算しただけでは、
     * **開いたときの実際の位置と項目数に合っていない高さのまま**になる。
     * `.dplayer-setting-box` に付く `dplayer-setting-box-quality` クラスの出入りを見て、
     * 開いた直後に計算し直す
     * @param container DPlayer のルート要素
     */
    private setupQualityPanelOpenHook(container: HTMLElement): void {
        if (typeof MutationObserver === 'undefined') return;

        const box = container.querySelector('.dplayer-setting-box') as HTMLElement | null;
        if (box === null) return;

        this.qualityPanelOpenObserver?.disconnect();
        const observer = new MutationObserver(() => {
            // 設定 (最上位) パネルは副パネルの開閉と関係なく、開いた瞬間の位置で高さを決め直す
            this.applySettingsPanelSize(container);
            window.requestAnimationFrame(() => this.applySettingsPanelSize(container));

            if (box.classList.contains('dplayer-setting-box-quality') === false) return;

            const panel = container.querySelector('.dplayer-setting-quality-panel') as HTMLElement | null;
            if (panel === null) return;
            // クラスが付いた時点ではまだ開くアニメーションの途中なので、
            // レイアウト確定後にもう一度測り直す
            this.applyQualityPanelSize(panel, container);
            window.requestAnimationFrame(() => {
                if (box.classList.contains('dplayer-setting-box-quality') === true) {
                    this.applyQualityPanelSize(panel, container);
                }
            });
        });
        observer.observe(box, { attributes: true, attributeFilter: ['class'] });
        this.qualityPanelOpenObserver = observer;
    }

    /**
     * 設定 (最上位) パネルの高さを、開いた瞬間の実座標から決める。
     *
     * `.dplayer-setting-box` の既定の高さは `calc(100% - 72px)` で、狭いプレイヤーでは
     * 下の項目 (動画の統計情報・CM 自動スキップ) が箱の外へ出てヒットテストできなかった
     * (実測 393x800: 箱 145px / 項目 224px、初期表示で 9 項目中 5 項目しか押せない)。
     * 上限はプレイヤー上端 (`.dplayer` は overflow:hidden) からパネル下端までとし、
     * 収まるなら広げ過ぎず、収まらなければ `.dplayer-setting-origin-panel` 内でスクロールさせる。
     * 画質・再生速度・音声の副パネルは専用の計算 (`applyQualityPanelSize`) に任せ、高さを既定へ戻す
     * @param container DPlayer のルート要素
     */
    private applySettingsPanelSize(container: HTMLElement): void {
        const box = container.querySelector('.dplayer-setting-box') as HTMLElement | null;
        const origin = box?.querySelector('.dplayer-setting-origin-panel') as HTMLElement | null | undefined;
        if (box === null || box === undefined || origin === null || origin === undefined) return;

        // 画質の副パネルは `applyQualityPanelSize` が箱の高さまで決める
        if (box.classList.contains('dplayer-setting-box-quality') === true) return;
        if (box.classList.contains('dplayer-setting-box-speed') === true || box.classList.contains('dplayer-setting-box-audio') === true) {
            box.style.height = '';
            box.style.maxHeight = '';
            return;
        }

        // 箱は下端が固定されているため、高さを変えても下端 (パネル下端) の位置は動かない
        const boxRect = box.getBoundingClientRect();
        const playerTop = container.getBoundingClientRect().top;
        const limitPx = resolveSettingsPanelMaxHeight(playerTop, boxRect.bottom, origin.scrollHeight);
        box.style.height = `${limitPx}px`;
        box.style.maxHeight = `${limitPx}px`;
        // 収まらない項目はパネル内でスクロールさせる。指で触る端末でも辿れるように縦のパンを渡す
        origin.style.overflowY = 'auto';
        origin.style.touchAction = 'pan-y';
    }

    private applyQualityPanelSize(panel: HTMLElement, container: HTMLElement): void {
        // **DPlayer は項目数から設定パネルの見える高さを決める**。
        // `.dplayer-setting-box` の CSS 変数 `--quality-length` を使って
        // `clip-path: inset(calc(100% - 30px * var(--quality-length) - 54px) ...)` を当てるため、
        // 項目を差し替えた後にここを更新しないと、**古い項目数のまま上側が切り取られて見えなくなる**
        // (実測: 項目を 8 件へ増やしてもパネル実高 294px に対し clip は 144px = 30x3+54 のままで、
        //  上 3 件が表示されず、その位置のヒットテストも `.dplayer-mask` に落ちてクリックできなかった)。
        const box = container.querySelector('.dplayer-setting-box') as HTMLElement | null;
        const itemCount = panel.querySelectorAll('.dplayer-setting-quality-item').length;
        if (box !== null && itemCount > 0) {
            box.style.setProperty('--quality-length', `${itemCount}`);
        }
        panel.style.maxWidth = 'calc(100vw - 32px)';
        // **親の `.dplayer-setting-box` を超えさせない**。box は `overflow: hidden` なので、
        // はみ出した部分は表示もヒットテストもされず、**溢れているのにホイールで動かせない**状態になる
        // (実測: 1280x420 でパネル 290px / box 284px となり、パネル中央の elementFromPoint が
        // `.dplayer-mask` を返してスクロールできなかった)。
        // `100%` を先に効かせ、プレイヤー高・ビューポート由来の上限はそれ以下のときだけ効かせる
        // **上限は「パネル下端からビューポート上端まで」で決める**。プレイヤー高だけで抑えると、
        // プレイヤーが画面の下寄りにあって上に余地があるときまで縮めてしまい、
        // 項目数が多いとスクロールしないと下の項目へ届かなくなる
        // (実測: 1280x420 でプレイヤー高 356px のとき上限 290px、必要な 354px に届かず
        //  末尾 2 項目が box の外へ出て elementFromPoint で拾えなかった)。
        // 一旦上限を外して実際の必要高とパネル下端を測り、それから上限を当て直す
        panel.style.maxHeight = 'none';
        const rect = panel.getBoundingClientRect();
        const contentHeight = panel.scrollHeight;
        const limitPx = resolveQualityPanelMaxHeight(container.clientHeight, window.innerHeight, rect.bottom, contentHeight);
        panel.style.maxHeight = `${limitPx}px`;
        // DPlayer は `--quality-length` から clip-path で見える範囲を決めるため、
        // 実際に与えた高さより広く見せようとすると box の外へ出た項目が押せなくなる。
        // 収まらなかったぶんはパネル内でスクロールさせる
        if (box !== null) {
            box.style.maxHeight = `${limitPx}px`;
            // 箱の既定の高さ (`calc(100% - 72px)`) が上限より低いと、パネルの下側が箱で切れて押せない
            // (実測 393x660: 箱 145px / パネル 204px で 8 項目中 3 項目)。必要な高さがあるときだけ上限まで広げる
            box.style.height = `${limitPx}px`;
        }
        panel.style.overflowY = 'auto';
        // 指で触る端末でも一覧を辿れるようにする (縦方向のパンをブラウザへ渡す)
        panel.style.touchAction = 'pan-y';
    }

    /**
     * DPlayer の設定 > 音声パネルへ音声トラック切替を組み込む
     *
     * DPlayer 標準の音声切替は mpegts.js / hls.js が持つ音声トラックを直接切り替える実装で、
     * 「サーバー側でストリームを作り直して音声を変える」EPGStation の方式には使えない。
     * パネルの DOM だけを流用し、選択時の動作を onSelect に差し替える
     * @param option.tracks: 表示する音声トラック一覧 (2 件未満なら切替 UI は出ない)
     * @param option.current: 現在選択中のトラック
     * @param option.onSelect: 選択時に呼ばれる (失敗時は例外を投げる)
     */
    /**
     * 実況の過去ログ取得に失敗したとき、プレイヤー上に通知を出すか
     * @return boolean
     */
    protected shouldNoticeJikkyoError(): boolean {
        return true;
    }

    protected setupAudioTrackSwitch(option: {
        tracks: apid.VideoAudioTrack[];
        current: apid.AudioTrackSpecifier;
        onSelect: (track: apid.AudioTrackSpecifier) => Promise<void>;
    }): void {
        if (this.dp === null) {
            return;
        }

        DPlayerEnhancer.applyAudioTrackSwitcher(this.dp as any, option);
    }

    /** Web Audio API が使える環境の AudioContext を返す。 */
    protected static getAudioContextConstructor(): typeof AudioContext | null {
        const ctor = window.AudioContext ?? (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

        return typeof ctor === 'undefined' ? null : ctor;
    }

    /** デュアルモノラルを左右のチャンネルから取り出す Web Audio グラフを生成する。 */
    protected setupDualMonoAudioGraph(video: HTMLVideoElement): boolean {
        if (this.audioContext !== null) return true;

        try {
            const AudioContextConstructor = BaseVideo.getAudioContextConstructor();
            if (AudioContextConstructor === null) return false;

            const context = new AudioContextConstructor();
            const source = context.createMediaElementSource(video);
            const splitter = context.createChannelSplitter(2);
            const merger = context.createChannelMerger(2);
            source.connect(context.destination);
            this.audioContext = context;
            this.audioSource = source;
            this.audioSplitter = splitter;
            this.audioMerger = merger;
            return true;
        } catch (err) {
            console.error(err);
            this.destroyNativeAudioTrackSwitch();
            return false;
        }
    }

    /** Web Audio API でデュアルモノラルの主音声・副音声を切り替える。 */
    protected async selectDualMonoAudioTrack(selected: apid.AudioTrackSpecifier): Promise<void> {
        const video = (this.dp as any)?.video as HTMLVideoElement | undefined;
        if (typeof video === 'undefined') return;
        if (selected !== 'sub' && this.audioContext === null) return;
        if (this.setupDualMonoAudioGraph(video) === false) return;
        if (this.audioContext === null || this.audioSource === null || this.audioSplitter === null || this.audioMerger === null) return;

        await this.audioContext.resume();
        this.audioSource.disconnect();
        this.audioSplitter.disconnect();
        this.audioMerger.disconnect();
        if (selected === 'sub') {
            this.audioSource.connect(this.audioSplitter);
            this.audioSplitter.connect(this.audioMerger, 1, 0);
            this.audioSplitter.connect(this.audioMerger, 1, 1);
            this.audioMerger.connect(this.audioContext.destination);
        } else {
            // main は元のステレオを維持。通常のステレオ放送をモノラル化しない。
            this.audioSource.connect(this.audioContext.destination);
        }
    }

    /** Web Audio API のデュアルモノラル用リソースを破棄する。 */
    protected destroyNativeAudioTrackSwitch(): void {
        try {
            this.audioSource?.disconnect();
            this.audioSplitter?.disconnect();
            this.audioMerger?.disconnect();
            void this.audioContext?.close();
        } catch (err) {
            console.error(err);
        }
        this.audioContext = null;
        this.audioSource = null;
        this.audioSplitter = null;
        this.audioMerger = null;
    }

    /**
     * チャプターを保持し、シークバー上のマーカーとキーボード操作を有効にする
     * @param chapters: apid.VideoChapter[] 開始位置の昇順
     */
    protected setChapters(chapters: apid.VideoChapter[]): void {
        this.chapters = chapters.slice().sort((a, b) => a.startAt - b.startAt);
        this.previousCmTime = null;
        this.skippedCmBlocks = [];
        this.lastSkippedCm = null;
        this.updateCmHighlights();
    }

    /**
     * 保持しているチャプターを返す
     * @return apid.VideoChapter[]
     */
    protected getChapters(): apid.VideoChapter[] {
        return this.chapters;
    }

    /**
     * DPlayer 生成用オプションへチャプターのシークバーマーカーを設定する
     * DPlayer は highlight を生成時にしか読まないため、createPlayer の前に呼ぶこと
     * @param options: DPlayerType.Options
     * @param duration: number 動画全体の長さ (秒)
     */
    protected applyChapterHighlights(options: DPlayerType.Options, duration: number): void {
        const highlights = DPlayerEnhancer.buildChapterHighlights(this.chapters, duration);
        if (highlights.length > 0) {
            options.highlight = highlights;
        }
    }

    /**
     * 次のチャプターへ移動する
     * @return boolean 移動先があった場合 true
     */
    public seekToNextChapter(): boolean {
        return DPlayerEnhancer.seekToNextChapter(this.createChapterNavigation());
    }

    /**
     * 前のチャプター (再生位置がチャプター先頭付近でなければ現在のチャプターの先頭) へ移動する
     * @return boolean 移動先があった場合 true
     */
    public seekToPreviousChapter(): boolean {
        return DPlayerEnhancer.seekToPreviousChapter(this.createChapterNavigation());
    }

    /**
     * チャプター移動用の操作をまとめる
     * @return DPlayerEnhancer.ChapterNavigation
     */
    private createChapterNavigation(): DPlayerEnhancer.ChapterNavigation {
        return {
            chapters: this.chapters,
            getCurrentTime: () => this.getCurrentTime(),
            seek: (time: number) => {
                this.setCurrentTime(time);
                const chapter = DPlayerEnhancer.findChapterAt(this.chapters, time);
                if (chapter !== null) {
                    (this.dp as any)?.notice?.(chapter.title ?? 'チャプター', 2000);
                }
            },
        };
    }

    /**
     * EPGStation 独自のキーボードショートカットを有効にする。
     *
     * DPlayer 標準のホットキー (space / 矢印キー / f など) は DPlayer 自身が処理するため、
     * ここでは標準に無い操作だけを足す。**キー入力はプレイヤーにフォーカスがあるときだけ拾う**
     * (画面全体で拾うと検索フォームへの入力を奪ってしまう)
     */
    private setupExtraHotkeys(): void {
        const dp = this.dp as any;
        const element: HTMLElement | undefined = dp?.container;
        if (typeof element === 'undefined' || element === null) {
            return;
        }

        this.extraHotkeyHandler = (e: KeyboardEvent): void => {
            this.handleExtraHotkey(e);
        };
        element.addEventListener('keydown', this.extraHotkeyHandler, true);

        // 映像部分 (div) はフォーカスを受け取れないため、そこをクリックしても keydown が container に届かず
        // 独自ショートカットが効かなかった。container をフォーカス可能にし、プレイヤー内を押したら container へフォーカスを移す
        // (ボタン・入力欄など自分でフォーカスを持つ要素を押した場合はそのまま)
        if (element.hasAttribute('tabindex') === false) element.setAttribute('tabindex', '-1');
        this.extraHotkeyPointerHandler = (e: PointerEvent): void => {
            const target = e.target as HTMLElement | null;
            if (target === null || target.closest('button, input, textarea, select, a, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]') !== null) return;
            element.focus({ preventScroll: true });
        };
        element.addEventListener('pointerdown', this.extraHotkeyPointerHandler);
    }

    /**
     * 独自ショートカットの処理本体
     *
     * - `,` / `.`: 1 フレーム (約 1/30 秒) 単位のコマ送り (一時停止してから動かす)
     * - `[` / `]`: 前後のチャプターへ移動
     * - `c`: 字幕の表示切り替え
     * - `i`: 統計情報パネルの表示切り替え
     * @param e: KeyboardEvent
     */
    private handleExtraHotkey(e: KeyboardEvent): void {
        if (e.metaKey === true || e.altKey === true || (e.ctrlKey === true && !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key))) {
            return;
        }

        // 入力欄 (コメント入力など) にフォーカスがある間は横取りしない
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable === true) {
            return;
        }
        if (isListedVideoShortcut(e) === false) return;

        if (isCaptureShortcut(e) === true) {
            this.dp?.container.querySelector<HTMLElement>('.dplayer-camera-icon')?.click();
            e.preventDefault();
            e.stopImmediatePropagation();
            return;
        }

        switch (e.key) {
            case 'ArrowLeft':
            case 'ArrowRight': {
                if ((this.dp as any)?.options?.live === true) return;
                if (e.ctrlKey === true || e.shiftKey === true) {
                    const delta = e.ctrlKey ? 15 : 30;
                    this.setCurrentTime(Math.max(0, this.getCurrentTime() + (e.key === 'ArrowRight' ? delta : -delta)));
                    break;
                }
                if (e.ctrlKey === false && e.shiftKey === false) {
                    this.setCurrentTime(Math.max(0, this.getCurrentTime() + (e.key === 'ArrowRight' ? 5 : -5)));
                    break;
                }
                return;
            }
            case 'ArrowUp':
            case 'ArrowDown':
                if (e.ctrlKey !== true) return;
                if (this.dp !== null) this.dp.volume(Math.max(0, Math.min(1, this.dp.volume() + (e.key === 'ArrowUp' ? 0.05 : -0.05))));
                break;
            case 'q':
            case 'Q':
                if (this.dp !== null) this.dp.video.muted = !this.dp.video.muted;
                break;
            case 'E':
            case 'e':
                (this.dp as any)?.template?.pipButton?.click?.();
                break;
            case 'D':
            case 'd':
                (this.dp as any)?.template?.showDanmaku?.click?.();
                break;
            case '+':
            case '-': {
                if (this.dp === null) return;
                const speeds = BaseVideo.PLAYBACK_SPEEDS;
                const current = speeds.reduce((best, speed) => (Math.abs(speed - this.dp!.video.playbackRate) < Math.abs(best - this.dp!.video.playbackRate) ? speed : best), 1);
                const index = speeds.indexOf(current);
                const next = speeds[Math.max(0, Math.min(speeds.length - 1, index + (e.key === '-' ? -1 : 1)))];
                (this.dp as any).speed(next);
                break;
            }
            case 'f':
            case 'F':
                (this.dp as any)?.fullScreen?.toggle?.();
                break;
            case '?':
                this.showShortcutHelp();
                break;
            case ',':
            case '.': {
                this.pause();
                const delta = e.key === '.' ? BaseVideo.FRAME_STEP_SECONDS : -BaseVideo.FRAME_STEP_SECONDS;
                this.setCurrentTime(Math.max(0, this.getCurrentTime() + delta));
                break;
            }
            case '[':
                if (this.seekToPreviousChapter() === false) {
                    return;
                }
                break;
            case ']':
                if (this.seekToNextChapter() === false) {
                    return;
                }
                break;
            case 'c':
                if (this.isEnabledSubtitles() === false) {
                    return;
                }
                if (this.isShowingSubtitle() === true) {
                    this.disabledSubtitle();
                } else {
                    this.showSubtitle();
                }
                break;
            case 'i':
                (this.dp as any)?.infoPanel?.toggle?.();
                break;
            default:
                return;
        }

        e.preventDefault();
        e.stopImmediatePropagation();
    }

    private showShortcutHelp(): void {
        if (typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 599px)').matches) return;
        document.dispatchEvent(new CustomEvent('epgstation-shortcut-help', { detail: VIDEO_SHORTCUTS }));
    }

    /**
     * 独自ショートカットの後片付け
     */
    private destroyExtraHotkeys(): void {
        const element: HTMLElement | undefined = (this.dp as any)?.container;
        if (this.extraHotkeyHandler !== null && typeof element !== 'undefined' && element !== null) {
            element.removeEventListener('keydown', this.extraHotkeyHandler, true);
        }
        if (this.extraHotkeyPointerHandler !== null && typeof element !== 'undefined' && element !== null) {
            element.removeEventListener('pointerdown', this.extraHotkeyPointerHandler);
        }
        this.extraHotkeyHandler = null;
        this.extraHotkeyPointerHandler = null;
    }

    /** 実況の接続状態を返す。 */
    public getJikkyoConnectionState(): ReturnType<JikkyoCommentClient['getState']> | null {
        return this.jikkyoCommentClient?.getState() ?? null;
    }

    /** コメント描画の統計を返す。 */
    public getCommentStats(): ReturnType<CommentScheduler<JikkyoComment>['getStats']> | null {
        return this.commentScheduler?.getStats() ?? null;
    }

    private clearLiveJikkyoError(): void {
        if (!this.liveJikkyoErrorShown) return;
        this.liveJikkyoErrorShown = false;
        window.dispatchEvent(new CustomEvent('jikkyo-connection-error', { detail: null }));
    }

    /**
     * ニコニコ実況の実況チャンネル ID (jk1 など) を返す
     * 実況コメントを表示する場合はサブクラスでオーバーライドする
     * @return string | null 実況コメントを表示しない場合は null
     */
    protected getJikkyoChannelId(): string | null {
        return null;
    }

    /** ライブ配信としてコメント投稿できる視聴か */
    protected isJikkyoCommentPostAvailable(): boolean {
        return false;
    }

    /**
     * 録画再生用のニコニコ実況過去ログ取得情報を返す
     */
    protected getJikkyoKakologOption(): { jikkyoChannelId: string; startAt: number; endAt: number } | null {
        return null;
    }

    /**
     * ライブ実況のコメントを配信遅延の分だけ遅らせて描画する
     * コメントは実時間で届くのに対し、映像はチューナー → エンコード → 配信 → 再生の分だけ
     * 遅れているため、そのまま描画すると映像より先にコメントが流れてしまう
     */
    private drawJikkyoCommentWithDelay(comment: JikkyoComment): void {
        this.enqueueJikkyoComment(comment, this.getJikkyoDelayMs());
    }

    /** 描画時刻を一つのキューに登録する。 */
    private enqueueJikkyoComment(comment: JikkyoComment, delay: number): void {
        this.commentScheduler?.enqueue(comment, Date.now() + delay);
    }

    /** 映像の停止を検知し、描画可能なコメントだけを周期的に取り出す。 */
    private startCommentScheduler(isLive: boolean): void {
        if (this.dp === null) return;
        this.stopCommentScheduler();
        this.ensureCommentMuteSettings();
        this.commentScheduler = markRaw(new CommentScheduler<JikkyoComment>({
            isMuted: comment => isJikkyoCommentMuted(comment, this.compiledCommentMuteSettings),
        }));
        let video = this.dp.video;
        let waiting = video.readyState < 3;
        let lastTime = video.currentTime;
        let lastProgress = Date.now();
        let offset = container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue().jikkyoLiveOffsetSec;
        const onWaiting = (): void => { waiting = true; };
        const onPlaying = (): void => { waiting = false; lastProgress = Date.now(); };
        const onSeeking = (): void => { this.commentScheduler?.reset(); lastProgress = Date.now(); };
        const bindVideo = (): void => {
            video.addEventListener('waiting', onWaiting);
            video.addEventListener('playing', onPlaying);
            video.addEventListener('seeking', onSeeking);
        };
        const unbindVideo = (): void => {
            video.removeEventListener('waiting', onWaiting);
            video.removeEventListener('playing', onPlaying);
            video.removeEventListener('seeking', onSeeking);
        };
        bindVideo();
        this.commentSchedulerCleanup = unbindVideo;
        this.commentSchedulerTimer = window.setInterval(() => {
            const now = Date.now();
            if (this.dp !== null && video !== this.dp.video) {
                unbindVideo();
                video = this.dp.video;
                bindVideo();
                this.commentScheduler?.reset();
                waiting = video.readyState < 3;
                lastTime = video.currentTime;
                lastProgress = now;
            }
            if (video.currentTime !== lastTime) {
                lastTime = video.currentTime;
                lastProgress = now;
                if (video.readyState >= 3) waiting = false;
            } else if (video.paused) {
                lastProgress = now;
            }
            if (isLive) {
                if (this.jikkyoCommentClient?.getState() === 'live') this.clearLiveJikkyoError();
                const nextOffset = container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue().jikkyoLiveOffsetSec;
                if (offset !== nextOffset) {
                    offset = nextOffset;
                    this.commentScheduler?.reset();
                }
            }
            // DPlayer の弾幕初期化前は取り出さず、期限またはキュー上限まで保持する。
            const danmaku = this.dp === null ? null : (this.dp as any).danmaku;
            const danmakuReady = danmaku !== null && typeof danmaku !== 'undefined' && typeof danmaku.draw === 'function';
            const comments = this.commentScheduler?.tick(now, {
                paused: video.paused || video.ended || video.seeking,
                waiting: waiting || !danmakuReady,
                stalled: !video.paused && now - lastProgress >= 1000,
            }) ?? [];
            for (const comment of comments) {
                this.commentScheduler?.recordResult(this.drawJikkyoComment(comment));
            }
        }, 100);
    }

    private stopCommentScheduler(): void {
        if (this.commentSchedulerTimer !== null) window.clearInterval(this.commentSchedulerTimer);
        this.commentSchedulerTimer = null;
        this.commentSchedulerCleanup?.();
        this.commentSchedulerCleanup = null;
        this.commentScheduler?.reset();
        this.commentScheduler = null;
    }

    /**
     * ライブ実況コメントを遅らせる時間 (ミリ秒) を求める
     *   サーバ遅延  : TDT / TOT の放送時刻とサーバがそれを受け取った時刻の差
     *                 (チューナー → Mirakurun → EPGStation の遅れ)
     *   再生側の遅延: 受信済みバッファの末尾と再生位置の差
     *   手動補正    : 設定値 (環境ごとのずれを詰めるため)
     */
    private getJikkyoDelayMs(): number {
        const setting = container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue();
        return getJikkyoLiveDelayMs(this.broadcastTime, this.getPlaybackBufferDelayMs(), setting.jikkyoLiveOffsetSec);
    }

    /**
     * 受信済みバッファの末尾と再生位置の差 (ミリ秒)
     * ライブ再生ではこれがそのまま「映像が実時間からどれだけ遅れて表示されているか」に近い
     */
    private getPlaybackBufferDelayMs(): number {
        const video = this.dp === null ? null : (this.dp as any).video;
        if (video === null || typeof video === 'undefined' || typeof video.buffered === 'undefined') {
            return 0;
        }

        try {
            if (video.buffered.length === 0) {
                return 0;
            }
            const bufferedEnd = video.buffered.end(video.buffered.length - 1);
            const delay = (bufferedEnd - video.currentTime) * 1000;

            return delay > 0 ? delay : 0;
        } catch (err) {
            // buffered へのアクセスは状態によっては例外になる
            return 0;
        }
    }

    /**
     * 配信中の映像の放送時刻を定期的に取り直す
     */
    private startBroadcastTimePolling(): void {
        const channelId = this.getChannelId();
        if (channelId === null) {
            return;
        }

        const update = async (): Promise<void> => {
            try {
                const streamApiModel = container.get<IStreamApiModel>('IStreamApiModel');
                const info = await streamApiModel.getStreamInfo(false);
                const item = info.items.find(x => x.channelId === channelId && typeof x.broadcastTime !== 'undefined');
                this.broadcastTime = item?.broadcastTime ?? null;
            } catch (err) {
                // 取得できなくてもコメント表示自体は続ける (補正が効かなくなるだけ)
                console.error(err);
            }
        };

        void update();
        this.broadcastTimeTimerId = window.setInterval(() => {
            void update();
        }, BaseVideo.BROADCAST_TIME_INTERVAL);
    }

    /**
     * 放送時刻の取得を止め、遅延待ちのコメントを破棄する
     */
    private stopJikkyoDelay(): void {
        if (this.broadcastTimeTimerId !== null) {
            window.clearInterval(this.broadcastTimeTimerId);
            this.broadcastTimeTimerId = null;
        }
        this.broadcastTime = null;
    }

    /**
     * 視聴中の放送局 id を返す (ライブ視聴のコンポーネントで override する)
     */
    protected getChannelId(): apid.ChannelId | null {
        return null;
    }

    /**
     * ニコニコ実況コメントを DPlayer の弾幕として描画する
     */
    private drawJikkyoComment(comment: JikkyoComment): boolean {
        // 自己投稿は従来どおり即時表示し、共通のミュート設定を適用する。
        if (comment.isSelf === true) {
            this.ensureCommentMuteSettings();
            if (isJikkyoCommentMuted(comment, this.compiledCommentMuteSettings)) return true;
        }
        const danmaku = this.dp === null ? null : (this.dp as any).danmaku;
        if (danmaku === null || typeof danmaku === 'undefined' || typeof danmaku.draw !== 'function') return false;
        this.$emit('jikkyoComment', comment);
        try {
            danmaku.draw({
                text: comment.text,
                color: comment.color,
                type: comment.type,
                size: comment.size,
                border: comment.isSelf === true,
            });
            return true;
        } catch (err) {
            console.error(err);
            return false;
        }
    }

    /** 録画実況の表示中弾幕を消す (ライブ実況の遅延補正には触れない) */
    private clearRecordedJikkyoDanmaku(): void {
        this.commentScheduler?.reset();
        const danmaku = this.dp === null ? null : (this.dp as any).danmaku;
        if (danmaku === null || typeof danmaku === 'undefined' || typeof danmaku.clear !== 'function') {
            return;
        }

        try {
            danmaku.clear();
        } catch (err) {
            console.error(err);
        }
    }

    /** 録画実況のシーク・ストリーム再生成開始を通知する */
    protected beginRecordedJikkyoTransition(): void {
        if (this.jikkyoKakologClient !== null) this.clearRecordedJikkyoDanmaku();
    }

    /**
     * 録画実況のシーク確定を通知する。
     * 表示時刻は JikkyoKakologClient 内で `videoFile.startAt + 再生位置` に統一する。
     * @param playbackTime VirtualTimeline 上の絶対再生位置 (秒)
     */
    protected completeRecordedJikkyoSeek(playbackTime?: number): void {
        if (this.jikkyoKakologClient === null) return;

        const time = resolveRecordedJikkyoPlaybackTime(playbackTime ?? this.getJikkyoPlaybackTime());
        if (time === null) return;

        this.clearRecordedJikkyoDanmaku();
        this.jikkyoKakologClient.sync(time);
    }

    /** 録画実況へ渡す再生位置。ストリーム再生成中はサブクラスが null を返す */
    protected getJikkyoPlaybackTime(): number | null {
        return resolveRecordedJikkyoPlaybackTime(this.getCurrentTime());
    }

    /**
     * DPlayer インスタンスを破棄する
     */
    protected destroyPlayer(preserveRecordedJikkyo: boolean = false): void {
        this.destroySceneSearchControls();
        this.destroyPlayerRestartControl();
        this.isCommentMuteDisposed = true;
        window.removeEventListener('storage', this.onCommentMuteSettingsStorage);
        window.removeEventListener('jikkyo-comment-mute-settings-updated', this.refreshCommentMuteSettings);
        this.isCommentMuteListenerRegistered = false;
        // 非同期 teardown の間に video / canvas が DOM から外れる前に旧字幕 renderer を止める。
        // `this.dp` の現在個体だけを対象にし、画質切替で併存中の新個体には触れない。
        if (this.dp !== null) DPlayerEnhancer.hideAribb24Renderers(this.dp as any);
        this.playbackGeneration++;
        this.clearPlaybackBufferRecovery();
        this.qualityPanelResizeObserver?.disconnect();
        this.qualityPanelResizeObserver = null;
        this.qualityPanelOpenObserver?.disconnect();
        this.qualityPanelOpenObserver = null;
        this.destroyStatisticsMenu();
        this.destroyLShapeCrop();
        this.destroyExtraHotkeys();
        if (this.screenshotButton !== null && this.screenshotClickHandler !== null) {
            this.screenshotButton.removeEventListener('click', this.screenshotClickHandler, true);
        }
        this.screenshotButton = null;
        this.screenshotClickHandler = null;
        this.destroyDataBroadcastingControl();
        this.stopJikkyoDelay();
        this.stopCommentScheduler();
        this.clearLiveJikkyoError();
        if (this.jikkyoCommentClient !== null) {
            this.jikkyoCommentClient.destroy();
            this.jikkyoCommentClient = null;
        }
        if (this.jikkyoKakologClient !== null && preserveRecordedJikkyo === false) {
            this.jikkyoKakologClient.destroy();
            this.jikkyoKakologClient = null;
        }

        this.isResolvingQuality = false;
        this.pendingQualityPlaybackReady = null;
        this.pendingRecordedJikkyoPlaybackTime = null;
        this.qualitySwitchTrace = null;

        if (this.virtualTimeline !== null) {
            this.virtualTimeline.destroy();
            this.virtualTimeline = null;
        }

        if (this.dp === null) {
            return;
        }

        this.dp.destroy();
        this.dp = null;
    }

    /** Install recording-wide scene search UI on this player's seek bar. */
    protected installSceneSearchControls(sceneSearch: apid.VideoSceneSearch | null): void {
        this.destroySceneSearchControls();
        if (sceneSearch === null || this.dp === null) return;
        this.sceneSearchControlsCleanup = attachDPlayerSceneSearchControls(
            this.dp as any,
            sceneSearch,
            () => this.getDuration(),
            position => this.setCurrentTime(position, false),
        );
    }

    private destroySceneSearchControls(): void {
        this.sceneSearchControlsCleanup?.();
        this.sceneSearchControlsCleanup = null;
    }

    /**
     * DPlayer のシークバーを動画全体の時間軸で扱うか
     * 再生位置からエンコードし直すストリーミング再生用。サブクラスでオーバーライドする
     * @return boolean
     */
    protected isEnabledVirtualTimeline(): boolean {
        return false;
    }

    // データ放送 (BML) のシーク位置計算用の videoFile サイズ (byte)。取得できていない場合は null (先頭からの視聴扱い)
    private videoFileSizeForDataBroadcasting: number | null = null;
    private dataBroadcastingStartAt: number | null = null;

    /**
     * DPlayer のインスタンスを返す (データ放送 (BML) 機能が DPlayer の DOM に直接介入するために使う)
     * @return DPlayer | null
     */
    public getDPlayer(): DPlayer | null {
        return this.dp;
    }

    /**
     * データ放送 (BML) の接続パラメータを返す。既定は null (データ放送非対応の video)
     * ライブ視聴のサブクラスは channelId から、録画視聴のサブクラスは videoFileId (+ シーク位置) から組み立てて override する
     * @return DataBroadcastingConnectParam | null
     */
    public getDataBroadcastingParam(): DataBroadcastingConnectParam | null {
        return null;
    }

    /**
     * データ放送のシーク位置計算に使う videoFile のサイズを取得しておく (取得できなくても視聴自体は継続する)
     * featureFlags.dataBroadcasting が無効な場合は何もしない (不要な API 呼び出しを避ける)
     * @param videoFileId: apid.VideoFileId
     */
    protected async fetchVideoFileSizeForDataBroadcasting(videoFileId: apid.VideoFileId): Promise<void> {
        this.videoFileSizeForDataBroadcasting = null;
        this.dataBroadcastingStartAt = null;

        const serverConfigModel = container.get<IServerConfigModel>('IServerConfigModel');
        if (isFeatureEnabled(serverConfigModel.getConfig(), 'dataBroadcasting') === false) {
            return;
        }

        try {
            const metadata = await container.get<IVideoApiModel>('IVideoApiModel').getMetadata(videoFileId);
            this.videoFileSizeForDataBroadcasting = metadata.size > 0 ? metadata.size : null;
            this.dataBroadcastingStartAt = Number.isFinite(metadata.startAt) ? metadata.startAt : null;
            if (this.dataBroadcastingStartAt === null) {
                // startAt が無い録画へ推測時刻を送ると、BML の時計を誤同期する。
                // TS 側の時刻を BMLBrowser が使えるため、録画時刻の上書きを行わない。
                console.warn('[DataBroadcasting] videoFile.startAt が無いため録画時計を同期しません');
            }
        } catch (err) {
            console.error(err);
        }
    }

    /** 保存済み録画のデータ放送シーク計算に使うファイル情報を設定する。 */
    protected setDataBroadcastingFileInfo(fileSize: number | null, startAt: number | null): void {
        this.videoFileSizeForDataBroadcasting = fileSize !== null && Number.isFinite(fileSize) && fileSize > 0 ? fileSize : null;
        this.dataBroadcastingStartAt = startAt !== null && Number.isFinite(startAt) ? startAt : null;
    }

    /** 録画ファイルの再生位置に対応する放送時刻を返す */
    public getDataBroadcastingTime(): number | null {
        return resolveDataBroadcastingTime(this.dataBroadcastingStartAt, this.getDataBroadcastingPlaybackTime());
    }

    /** データ放送時計へ渡す再生位置。ストリーム再生成中はサブクラスが null を返す */
    protected getDataBroadcastingPlaybackTime(): number | null {
        return this.getCurrentTime();
    }

    /**
     * 録画視聴用のデータ放送接続パラメータを組み立てる
     * seek は videoFile.size × (再生位置秒 / 総再生時間秒) で求めたバイト位置の概算
     * @param videoFileId: apid.VideoFileId
     * @return DataBroadcastingConnectParam
     */
    protected buildRecordedDataBroadcastingParam(videoFileId: apid.VideoFileId): DataBroadcastingConnectParam {
        if (this.videoFileSizeForDataBroadcasting === null) {
            return { type: 'epgStationRecorded', videoFileId };
        }

        const duration = this.getDuration();
        const seek = duration > 0 ? Math.max(0, Math.floor(this.videoFileSizeForDataBroadcasting * (this.getCurrentTime() / duration))) : 0;

        return { type: 'epgStationRecorded', videoFileId, seek };
    }

    /**
     * シーク無しで再生できる位置 (エンコード済み・バッファ済みの末尾) を返す (秒)
     * @return number
     */
    public getEncodedTime(): number {
        if (this.dp === null) {
            return 0;
        }

        const buffered = this.dp.video.buffered;

        return buffered.length === 0 ? 0 : buffered.end(buffered.length - 1);
    }

    /**
     * DPlayer のイベントを Vue イベントへ橋渡しする
     */
    private bindEvents(): void {
        if (this.dp === null) {
            return;
        }

        const dp = this.dp;
        const isCurrentPlayer = (): boolean => this.dp === dp;
        // <video> の状態 (待機・停止・エラー・落としたフレーム) を、アプリ内ログへ残す
        attachMediaElementLog((dp as unknown as { video?: HTMLMediaElement }).video, 'media');

        // 画質切替では DPlayer が <video> を作り直すため、L 字の切り取りを新しい要素へ当て直す
        dp.on('quality_end', () => {
            if (isCurrentPlayer()) this.applyLShapeCrop();
        });

        // 時刻更新
        dp.on('timeupdate', () => {
            if (isCurrentPlayer()) this.onTimeupdate();
        });

        // 読み込み中
        dp.on('waiting', () => {
            if (isCurrentPlayer()) this.onWaiting();
        });

        // 読み込み完了
        dp.on('loadeddata', () => {
            if (isCurrentPlayer()) this.onLoadeddata();
        });

        // 再生可能
        dp.on('canplay', (event?: Event) => {
            if (isCurrentPlayer() && (event?.target == null || event.target === dp.video)) this.onCanplay();
        });

        // 終了
        dp.on('ended', () => {
            if (isCurrentPlayer()) this.onEnded();
        });

        // 再生
        dp.on('play', () => {
            if (isCurrentPlayer()) this.onPlay();
        });

        // 実際に再生が始まった (play() 呼び出しの成否とは別。autoplay が成功したかの判定に使う)
        dp.on('playing', () => {
            if (isCurrentPlayer()) this.onPlaying();
        });

        // 停止
        dp.on('pause', () => {
            if (isCurrentPlayer()) this.onPause();
        });

        // 再生速度変化
        dp.on('ratechange', () => {
            if (isCurrentPlayer()) this.onRatechange();
        });

        // 音量変化
        dp.on('volumechange', () => {
            if (isCurrentPlayer()) this.onVolumechange();
        });

        // プレイヤーの起動失敗を親へ橋渡しする
        dp.on('error', (error: unknown) => {
            logApp('error', 'dplayer', `error ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`);
            if (isCurrentPlayer()) this.onError(error);
        });
    }

    /**
     * 時刻更新
     */
    protected onTimeupdate(): void {
        const now = this.getCurrentTime();
        const dp = this.dp as any;
        this.updateCmHighlights();
        const setting = container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue();
        if (setting.isEnableCmAutoSkip === true && dp?.options?.live !== true && dp?.video?.paused === false && this.chapters.length > 0) {
            const blocks = getCmBlocks(this.chapters);
            if (this.previousCmTime !== null && now - this.previousCmTime <= 2) {
                const target = findCmSkipTarget(this.previousCmTime, now, blocks, this.getDuration(), this.skippedCmBlocks);
                if (target !== null) {
                    const index = blocks.findIndex(block => block.endAt === target);
                    this.skippedCmBlocks.push(index);
                    this.lastSkippedCm = blocks[index];
                    this.previousCmTime = target;
                    this.isCmAutoSkipSeeking = true;
                    try {
                        this.setCurrentTime(target, true);
                    } finally {
                        this.isCmAutoSkipSeeking = false;
                    }
                    dp?.notice?.('CM をスキップしました', 3000);
                    this.showCmUndoButton();
                }
            }
        }
        this.previousCmTime = now;
        this.jikkyoKakologClient?.tick();
        this.$emit('timeupdate');
    }

    private setupCmSkipUndo(): void {
        const element = (this.dp as any)?.container as HTMLElement | undefined;
        if (element === undefined || element === null) return;
        const button = document.createElement('button');
        button.className = 'epgstation-cm-undo';
        button.textContent = 'CM を戻す';
        button.type = 'button';
        button.style.cssText =
            'position:absolute;right:16px;bottom:92px;z-index:20;min-height:44px;padding:8px 16px;border:0;border-radius:8px;background:#222;color:white;display:none;';
        button.addEventListener('click', () => {
            if (this.lastSkippedCm === null) return;
            const block = this.lastSkippedCm;
            this.setCurrentTime(block.startAt, true);
            const index = getCmBlocks(this.chapters).findIndex(item => item.startAt === block.startAt);
            this.skippedCmBlocks.push(index);
            this.lastSkippedCm = null;
            button.style.display = 'none';
        });
        element.appendChild(button);
        if ((this as any).cmUndoButton !== undefined) (this as any).cmUndoButton = button;
    }

    private showCmUndoButton(): void {
        const button = (this.dp as any)?.container?.querySelector('.epgstation-cm-undo') as HTMLElement | null;
        if (button === null) return;
        button.style.display = 'block';
        if (this.cmUndoTimer !== null) window.clearTimeout(this.cmUndoTimer);
        this.cmUndoTimer = window.setTimeout(() => {
            button.style.display = 'none';
            this.lastSkippedCm = null;
        }, 5000);
    }

    /** 外部からのシークで CM の外へ移動したら、次の進入に備えて消費済み状態を解除する。 */
    protected resetCmSkipStateForSeek(time: number): void {
        if (
            this.isCmAutoSkipSeeking === false &&
            shouldResetSkippedCmBlocksOnSeek(time, getCmBlocks(this.chapters)) === true
        ) {
            this.skippedCmBlocks = [];
        }
    }

    /** シークバーの CM 区間を赤く表示する。 */
    private updateCmHighlights(): void {
        const bar = (this.dp as any)?.template?.playedBarWrap as HTMLElement | undefined;
        if (bar === undefined || bar === null) return;

        const ranges = getCmHighlightRanges(getCmBlocks(this.chapters), this.getDuration());
        if (this.cmHighlightContainer !== bar || this.cmHighlightElements.length !== ranges.length) {
            this.cmHighlightElements.forEach(element => element.remove());
            this.cmHighlightElements = [];
            this.cmHighlightContainer = bar;
            for (const _range of ranges) {
                const element = document.createElement('div');
                element.className = 'epgstation-cm-highlight';
                element.setAttribute('aria-hidden', 'true');
                element.style.cssText =
                    'position:absolute;top:0;bottom:0;background:rgba(244,67,54,.58);border-radius:2px;pointer-events:none;z-index:2;';
                bar.insertBefore(element, bar.firstChild);
                this.cmHighlightElements.push(element);
            }
        }

        const duration = this.getDuration();
        if (duration <= 0) return;
        ranges.forEach((range, index) => {
            const element = this.cmHighlightElements[index];
            if (element === undefined) return;
            element.style.left = `${(range.startAt / duration) * 100}%`;
            element.style.width = `${((range.endAt - range.startAt) / duration) * 100}%`;
        });
    }

    /** 回線復帰時に未取得の実況過去ログを再取得する。 */
    public onJikkyoNetworkOnline(): void {
        this.jikkyoKakologClient?.retry();
    }

    /**
     * 読み込み中
     */
    protected onWaiting(): void {
        this.$emit('waiting');
    }

    /**
     * 読み込み完了
     */
    protected onLoadeddata(): void {
        this.$emit('loadeddata');
    }

    protected getVirtualTimelinePaused(): boolean {
        return this.dp?.video.paused ?? true;
    }

    protected canSeekInVirtualTimelineSource(time: number): boolean {
        const duration = this.dp?.video.duration ?? NaN;
        return Number.isFinite(duration) && time >= 0 && time <= duration;
    }

    /**
     * 再生可能
     */
    protected onCanplay(): void {
        const trace = this.qualitySwitchTrace;
        const currentVideo = this.dp?.video;
        if (trace !== null && currentVideo === trace.oldVideo) {
            this.$emit('canplay');
            return;
        }
        if (trace !== null && typeof currentVideo !== 'undefined' && currentVideo !== trace.oldVideo) {
            BaseVideo.logQualitySwitchTrace('playback-ready', trace, {
                elapsedMs: Math.round(performance.now() - trace.startedAt),
                oldVideo: BaseVideo.getVideoTransitionState(trace.oldVideo),
                newVideo: BaseVideo.getVideoTransitionState(currentVideo),
            });
            this.lastReadyQualitySwitchId = trace.id;
            this.qualitySwitchTrace = null;
        }
        const onPlaybackReady = this.pendingQualityPlaybackReady;
        this.pendingQualityPlaybackReady = null;
        onPlaybackReady?.();
        // 画質切替はストリーム再生成を伴うため、timeupdate を待たずに実況 index を貼り替える。
        const recordedPlaybackTime = this.pendingRecordedJikkyoPlaybackTime;
        this.pendingRecordedJikkyoPlaybackTime = null;
        if (recordedPlaybackTime !== null) {
            this.completeRecordedJikkyoSeek(recordedPlaybackTime);
        }
        this.$emit('canplay');
    }

    /**
     * 終了
     */
    protected onEnded(): void {
        this.$emit('ended');
    }

    /**
     * 再生
     */
    protected onPlay(): void {
        // 'playing' に到達すれば onPlaying() が下ろす。到達しないまま 'pause' へ落ちたら再生ブロック
        this.autoplayCheckPending = true;
        this.$emit('play');
    }

    /**
     * 実際に再生が始まった (readyState が進み映像が流れ始めた) タイミング
     */
    protected onPlaying(): void {
        this.autoplayCheckPending = false;
        this.$emit('playing');
    }

    /**
     * 停止
     *
     * play() 呼び出し (自動再生含む) 後、一度も 'playing' に到達しないまま 'pause' に
     * 落ちた場合はブラウザの自動再生ブロックとみなし、ユーザーに気付けるよう通知する。
     * DPlayer.play() は video.play() の Promise が reject されても呼び出し元に何も返さず、
     * 内部で pause() を呼ぶだけで黙って止まるため、ここで検知する
     */
    protected onPause(): void {
        if (this.autoplayCheckPending === true) {
            this.autoplayCheckPending = false;
            this.notifyPlaybackBlocked();
        }
        this.$emit('pause');
    }

    /**
     * 自動再生がブロックされたことをユーザーに通知する
     * (ミュートしての再生継続や再生ボタンの強調ではなく、通知に留める。
     * 音量を無断で変えるのは別の驚きを生み、再生ボタン自体は DPlayer が
     * pause 状態のアイコンに戻すため、それだけでも操作の起点は残っている)
     */
    private notifyPlaybackBlocked(): void {
        (this.dp as any)?.notice?.('自動再生がブロックされました。再生ボタンを押してください', 6000);
    }

    /**
     * 再生速度変化
     */
    protected onRatechange(): void {
        this.$emit('ratechange');
    }

    /**
     * 音量変化
     */
    protected onVolumechange(): void {
        this.$emit('volumechange');
    }

    /**
     * プレイヤーのエラーを親へ通知する
     * @param error: unknown
     */
    protected onError(error: unknown): void {
        this.$emit('error', error);
    }

    public beforeUnmount(): void {
        this.isBaseVideoUnmounted = true;
        window.removeEventListener('storage', this.onCommentMuteSettingsStorage);
        window.removeEventListener('jikkyo-comment-mute-settings-updated', this.refreshCommentMuteSettings);
        this.isCommentMuteListenerRegistered = false;
        if (this.isJikkyoOnlineListenerRegistered === true) {
            window.removeEventListener('online', this.onJikkyoNetworkOnline);
            this.isJikkyoOnlineListenerRegistered = false;
        }
        this.destroyPlayer();
    }

    /**
     * 動画再生
     */
    public async play(): Promise<void> {
        if (this.dp === null) {
            return;
        }

        this.dp.play();
    }

    /**
     * 動画停止
     */
    public pause(): void {
        if (this.dp === null) {
            return;
        }

        this.dp.pause();
    }

    /**
     * 停止中か
     */
    public paused(): boolean {
        return this.dp === null ? true : this.dp.paused;
    }

    /**
     * 再生速度を返す
     */
    public getPlaybackRate(): number {
        return this.dp === null ? 1.0 : this.dp.video.playbackRate;
    }

    /**
     * 再生速度を設定する
     */
    public setPlaybackRate(rate: number): void {
        if (this.dp === null) {
            return;
        }

        this.dp.speed(rate);
    }

    /**
     * 動画の長さを返す (秒)
     * @return number
     */
    public getDuration(): number {
        if (this.dp === null) {
            return 0;
        }

        const duration = this.dp.video.duration;

        return duration === Infinity || isNaN(duration) ? 0 : duration;
    }

    /**
     * 動画の現在再生位置を返す (秒)
     * @return number
     */
    public getCurrentTime(): number {
        if (this.dp === null) {
            return 0;
        }

        const currentTime = this.dp.video.currentTime;

        return currentTime === Infinity || isNaN(currentTime) ? 0 : currentTime;
    }

    /**
     * 再生位置設定
     * @param time: number (秒)
     * @param resume?: boolean シーク完了後に再生を続けるか (シーク前の再生状態)。
     *   ストリームを作り直す実装 (RecordedStreamingVideo 等) が「作り直し完了後に 1 回だけ」再開するのに使う。
     *   省略した場合は実装側がその場の再生状態から判断する (シーク前に停止していないホットキー操作など)
     */
    public setCurrentTime(time: number, resume?: boolean): void {
        if (this.dp === null || isValidPlaybackSyncPosition(time) === false) {
            return;
        }

        this.resetCmSkipStateForSeek(time);

        // 手動シーク・位置復元後は新しい基準位置を次の timeupdate で取り直す。
        // CM 内へ直接移動した操作を自動スキップと誤認しない。
        this.previousCmTime = null;
        this.$emit('playbackTransition');
        this.beginRecordedJikkyoTransition();
        this.dp.seek(time, true);
        applyPlaybackSeekAction(resume, {
            play: () => {
                void this.play();
            },
            pause: () => this.pause(),
        });
        this.completeRecordedJikkyoSeek();
    }

    /**
     * 音量を返す
     * @return number
     */
    public getVolume(): number {
        return this.dp === null || this.dp.video.muted ? 0 : this.dp.video.volume;
    }

    /**
     * mute 切り替え
     */
    public switchMute(): void {
        if (this.dp === null) {
            return;
        }

        this.dp.video.muted = !this.dp.video.muted;
    }

    /**
     * 音量設定
     * @param volume: number 0.0 ~ 1.0
     */
    public setVolume(volume: number): void {
        if (this.dp === null) {
            return;
        }

        this.dp.volume(volume, false, true);
    }

    /**
     * フルスクリーンリクエスト (DPlayer 標準 UI に委譲する)
     */
    public requestFullscreen(): boolean {
        if (this.dp === null) {
            return false;
        }

        this.dp.fullScreen.toggle('browser');

        return true;
    }

    /**
     * 字幕が有効か
     * @return boolean true で有効
     */
    public isEnabledSubtitles(): boolean {
        return this.dp !== null && this.dp.subtitle !== null;
    }

    /**
     * 字幕が表示されているか
     * @return boolean true で表示されている
     */
    public isShowingSubtitle(): boolean {
        return this.dp !== null && this.dp.subtitle !== null && this.dp.subtitle.container.classList.contains('dplayer-subtitle-hide') === false;
    }

    /**
     * 字幕を表示させる
     */
    public showSubtitle(): void {
        if (this.dp === null || this.dp.subtitle === null) {
            return;
        }

        this.dp.subtitle.show();
    }

    /**
     * 字幕を非表示にする
     */
    public disabledSubtitle(): void {
        if (this.dp === null || this.dp.subtitle === null) {
            return;
        }

        this.dp.subtitle.hide();
    }
}
