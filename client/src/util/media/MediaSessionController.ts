/**
 * Media Session API (OS のメディア操作・ロック画面の表示) の登録と解除
 *
 * 方針:
 * - navigator.mediaSession を引数で受け取る (テストではモックを渡せる)。非対応ブラウザ・ネイティブ実行では何もしない
 * - ネイティブ (Capacitor) は既存の BackgroundAudio / OS メディア制御を使うため、Web 用の登録を二重にしない
 * - ライブでは seek 系を登録しない (シークの意味が無いため)。録画は VirtualTimeline の動画全体の長さで位置を通知する
 * - video.duration は使わない (エンコード済みの長さで、ストリーミングでは動画全体と一致しない)
 */

/** 登録対象の操作名 */
export type MediaSessionActionName = 'play' | 'pause' | 'seekbackward' | 'seekforward' | 'seekto' | 'nexttrack';

/** dispose で null に戻す全操作 */
const ALL_ACTION_NAMES: readonly MediaSessionActionName[] = ['play', 'pause', 'seekbackward', 'seekforward', 'seekto', 'nexttrack'];

/** 既定の早送り・早戻し幅 (秒)。ブラウザが seekOffset を渡さないときに使う */
const DEFAULT_SEEK_OFFSET_SECONDS = 10;

/** navigator.mediaSession の必要な部分だけを表す型 (テストで差し替えるため) */
export interface MediaSessionLike {
    metadata: unknown;
    playbackState: 'none' | 'paused' | 'playing';
    setActionHandler(action: MediaSessionActionName, handler: ((details: MediaSessionActionDetailsLike) => void) | null): void;
    setPositionState?(state?: { duration: number; playbackRate: number; position: number }): void;
}

/** ハンドラに渡される詳細 (必要な項目だけ) */
export interface MediaSessionActionDetailsLike {
    seekOffset?: number;
    seekTime?: number;
}

/** MediaMetadata のコンストラクタ (テストで差し替えるため) */
export type MediaMetadataConstructorLike = new (init: {
    title: string;
    artist: string;
    album: string;
    artwork: Array<{ src: string; sizes: string; type: string }>;
}) => unknown;

/** 映像の操作を呼び出し側から受け取る (映像コンポーネントへの直接依存を避ける) */
export interface MediaSessionHandlers {
    play(): void;
    pause(): void;
    /** 録画のみ呼ばれる。offsetSeconds は負の値で巻き戻し */
    seekBy(offsetSeconds: number): void;
    /** 録画のみ呼ばれる。seconds は動画全体の時間軸 */
    seekTo(seconds: number): void;
    /** 次話・次チャンネル。渡されたときだけ nexttrack を登録する */
    nextTrack?: () => void;
}

export interface MediaSessionMetadata {
    title: string; // 番組名
    artist?: string; // 局名
    album?: string;
    artworkSrc?: string | null; // サムネイル / 局ロゴの URL
    artworkType?: string;
}

export interface MediaSessionControllerOptions {
    kind: 'live' | 'recorded';
    isNative: boolean;
    /** navigator.mediaSession。省略時 / 非対応なら何もしない */
    mediaSession?: MediaSessionLike | null;
    /** MediaMetadata。省略時 / 非対応なら metadata を設定しない */
    MediaMetadataConstructor?: MediaMetadataConstructorLike | null;
    handlers: MediaSessionHandlers;
    /** 動画全体から見た再生位置 (秒)。録画のみ使う */
    getPosition?: () => number;
    /** 動画全体の長さ (秒)。VirtualTimeline 側の値を返すこと。録画のみ使う */
    getDuration?: () => number;
}

/**
 * ブラウザの navigator.mediaSession を安全に取り出す。
 * @return MediaSessionLike | null 非対応なら null
 */
export function getBrowserMediaSession(): MediaSessionLike | null {
    if (typeof navigator === 'undefined') return null;
    const session = (navigator as { mediaSession?: unknown }).mediaSession as MediaSessionLike | undefined;
    return session !== undefined && session !== null && typeof session.setActionHandler === 'function' ? session : null;
}

/**
 * setPositionState に渡す値を作る。不正な値 (長さ不明・負の位置) なら null を返し、呼び出し側は更新しない
 * @param position 再生位置 (秒)
 * @param duration 動画全体の長さ (秒)
 * @return { duration, playbackRate, position } | null
 */
export function buildPositionState(position: number, duration: number): { duration: number; playbackRate: number; position: number } | null {
    if (Number.isFinite(duration) === false || duration <= 0) return null;
    const safePosition = Number.isFinite(position) ? Math.min(Math.max(position, 0), duration) : 0;
    return { duration, playbackRate: 1, position: safePosition };
}

export default class MediaSessionController {
    private readonly session: MediaSessionLike | null;
    private readonly options: MediaSessionControllerOptions;
    private enabled = false;
    private disposed = false;

    /**
     * 有効な場合は操作ハンドラを登録する。ネイティブ・非対応では何も登録しない
     * @param options 生成オプション
     */
    constructor(options: MediaSessionControllerOptions) {
        this.options = options;
        const session = options.mediaSession ?? null;
        this.session = session;
        if (options.isNative === true || session === null) return;

        this.enabled = true;
        this.registerHandler('play', () => this.options.handlers.play());
        this.registerHandler('pause', () => this.options.handlers.pause());

        // ライブは時間の概念が無いため seek 系を登録しない
        if (options.kind === 'recorded') {
            this.registerHandler('seekbackward', details => {
                this.options.handlers.seekBy(-(details?.seekOffset ?? DEFAULT_SEEK_OFFSET_SECONDS));
            });
            this.registerHandler('seekforward', details => {
                this.options.handlers.seekBy(details?.seekOffset ?? DEFAULT_SEEK_OFFSET_SECONDS);
            });
            this.registerHandler('seekto', details => {
                const seekTime = details?.seekTime;
                if (typeof seekTime === 'number' && Number.isFinite(seekTime) && seekTime >= 0) this.options.handlers.seekTo(seekTime);
            });
        }

        if (typeof options.handlers.nextTrack === 'function') {
            const nextTrack = options.handlers.nextTrack;
            this.registerHandler('nexttrack', () => nextTrack());
        }
    }

    /** 有効 (Web で Media Session が使える) かどうか */
    public isEnabled(): boolean {
        return this.enabled && this.disposed === false;
    }

    /** 非同期に解決された次話の有無に応じて操作を更新する */
    public setNextTrack(nextTrack: (() => void) | null): void {
        if (this.isEnabled() === false || this.session === null) return;
        try {
            this.session.setActionHandler('nexttrack', nextTrack === null ? null : () => nextTrack());
        } catch {
            // 非対応ブラウザでは再生を継続する
        }
    }

    /**
     * OS 側に出す番組情報を設定する
     * @param metadata 番組名・局名・サムネイル
     */
    public setMetadata(metadata: MediaSessionMetadata): void {
        if (this.isEnabled() === false || this.session === null) return;
        const Constructor = this.options.MediaMetadataConstructor ?? null;
        if (Constructor === null) return;

        const artwork = typeof metadata.artworkSrc === 'string' && metadata.artworkSrc !== '' ? [{ src: metadata.artworkSrc, sizes: '512x512', type: metadata.artworkType ?? 'image/jpeg' }] : [];
        try {
            this.session.metadata = new Constructor({
                title: metadata.title,
                artist: metadata.artist ?? '',
                album: metadata.album ?? '',
                artwork,
            });
        } catch {
            // 古い実装で例外になっても再生は止めない
        }
    }

    /**
     * 再生状態 (再生中 / 一時停止) を OS 側へ伝える
     * @param playing 再生中なら true
     */
    public setPlaying(playing: boolean): void {
        if (this.isEnabled() === false || this.session === null) return;
        this.session.playbackState = playing === true ? 'playing' : 'paused';
    }

    /**
     * 録画の再生位置を OS 側へ伝える。ライブ・長さ不明のときは何もしない。
     * 位置と長さは動画全体の時間軸 (getPosition / getDuration) を使う。
     */
    public updatePositionState(): void {
        if (this.isEnabled() === false || this.session === null || this.options.kind !== 'recorded') return;
        if (typeof this.session.setPositionState !== 'function') return;
        if (this.options.getPosition === undefined || this.options.getDuration === undefined) return;

        const state = buildPositionState(this.options.getPosition(), this.options.getDuration());
        if (state === null) return;
        try {
            this.session.setPositionState(state);
        } catch {
            // 位置が長さを超えたときなどブラウザが拒否することがある。次の更新で直る
        }
    }

    /**
     * 登録した全操作・メタデータを既定の状態へ戻す。何度呼んでも安全
     */
    public dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        // 登録していない (ネイティブ・非対応) なら OS 側のセッションには触れない
        if (this.enabled === false || this.session === null) return;

        for (const action of ALL_ACTION_NAMES) {
            try {
                this.session.setActionHandler(action, null);
            } catch {
                // 非対応の操作名は例外になることがある
            }
        }
        try {
            this.session.metadata = null;
            this.session.playbackState = 'none';
        } catch {
            // 解除時の失敗は無視する
        }
    }

    /**
     * 操作ハンドラを 1 つ登録する。非対応の操作名で例外になっても他の登録を止めない
     * @param action 操作名
     * @param handler 登録するハンドラ
     */
    private registerHandler(action: MediaSessionActionName, handler: (details: MediaSessionActionDetailsLike) => void): void {
        if (this.session === null) return;
        try {
            this.session.setActionHandler(action, handler);
        } catch {
            // 対応していない操作はそのまま登録しない
        }
    }
}
