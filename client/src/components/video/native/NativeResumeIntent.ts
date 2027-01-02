/**
 * アプリの背景移行をまたぐ再生の意図と、視聴画面へ伝える音声トラックの選択を持つ。
 * 視聴画面は背景音声へ切り替わると NativeVideo を破棄して作り直すため、コンポーネントの外に置く。
 */

/** clock が停止を報告した直後に非表示になったら、OS が止めたと見なす時間 (ms) */
export const OS_PAUSE_BEFORE_HIDDEN_MS = 2000;

/** 引き継いだ停止の意図を使える期限 (ms)。古い指示で次の視聴を止めないため。8K は開始に 16 秒ほど掛かるので余裕を持たせる */
export const RESUME_PAUSED_EXPIRE_MS = 60000;

/**
 * 非表示になった時点で利用者が再生を求めていたかを返す。iOS は背景へ移ると映像を自動で止めるため、
 * 直前の clock による停止 (利用者の操作ではないもの) は再生中だったと見なす。
 * @param wantsPlayback 現在の意図
 * @param pausedByClockAt clock の停止報告で意図が false になった時刻。利用者の操作で止めたときは null
 * @param now 現在の時刻
 */
export const resolveIntentAtHidden = (wantsPlayback: boolean, pausedByClockAt: number | null, now: number): boolean =>
    wantsPlayback || (pausedByClockAt !== null && now - pausedByClockAt < OS_PAUSE_BEFORE_HIDDEN_MS);

let resumePausedAt: number | null = null;
let webResume: { paused: boolean; at: number } | null = null;

/** 次に作る NativeVideo を停止状態で読み込む (背景音声を停止したまま前面へ戻ったとき) */
export const setResumePaused = (paused: boolean, now: number = Date.now()): void => {
    resumePausedAt = paused ? now : null;
    webResume = { paused, at: now };
};

/**
 * WebView のプレイヤーへ引き継ぐ再生の意図を 1 回だけ返す。iOS の WebView は自動再生しないため、
 * 作り直した映像は明示的に再開する必要がある。
 * @return 背景から戻って作り直したときは 'play' か 'pause'、通常の視聴開始は null
 */
export const consumeWebResumeIntent = (now: number = Date.now()): 'play' | 'pause' | null => {
    const intent = webResume;
    webResume = null;
    if (intent === null || now - intent.at >= RESUME_PAUSED_EXPIRE_MS) return null;

    return intent.paused ? 'pause' : 'play';
};

/** 停止の指示があれば 1 回だけ返す */
export const consumeResumePaused = (now: number = Date.now()): boolean => {
    const at = resumePausedAt;
    resumePausedAt = null;

    return at !== null && now - at < RESUME_PAUSED_EXPIRE_MS;
};

/** 音声トラックの位置を、配信 API の audioTrack 指定へ直す */
export const toAudioTrackSpecifier = (index: number): string => (index <= 0 ? 'main' : index === 1 ? 'sub' : String(index));

let audioTrack = 'main';
const audioTrackListeners = new Set<(track: string) => void>();

/** 選択中の音声を通知する。null は既定 (主音声) へ戻す */
export const publishAudioTrack = (index: number | null): void => {
    const next = index === null ? 'main' : toAudioTrackSpecifier(index);
    if (next === audioTrack) return;
    audioTrack = next;
    audioTrackListeners.forEach(listener => listener(next));
};

export const getSelectedAudioTrack = (): string => audioTrack;

/** 選択の変化を購読する。戻り値で解除する */
export const onAudioTrackSelected = (listener: (track: string) => void): (() => void) => {
    audioTrackListeners.add(listener);

    return () => {
        audioTrackListeners.delete(listener);
    };
};
