/**
 * Screen Wake Lock API による画面スリープ抑止
 *
 * 方針:
 * - 再生中だけ 'screen' のロックを持つ。一時停止・終了で解放する
 * - 画面が非表示になるとブラウザはロックを外すため、こちらでも解放し、前面に戻ったとき再取得する
 * - wakeLock が無い環境 (非対応・非 HTTPS など) では何もしない
 * - ネイティブ実行では OS 側の再生制御に任せるため何もしない
 */

/** WakeLockSentinel の必要な部分 */
export interface WakeLockSentinelLike {
    readonly released: boolean;
    release(): Promise<void>;
}

/** navigator.wakeLock の必要な部分 */
export interface WakeLockLike {
    request(type: 'screen'): Promise<WakeLockSentinelLike>;
}

/** document の必要な部分 (visibilitychange の購読と表示状態) */
export interface WakeLockDocumentLike {
    readonly visibilityState: string;
    addEventListener(type: 'visibilitychange', listener: () => void): void;
    removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

export interface WakeLockControllerOptions {
    isNative: boolean;
    /** navigator.wakeLock。null / undefined なら何もしない */
    wakeLock?: WakeLockLike | null;
    /** visibilitychange を監視する document。null なら前面復帰の再取得はしない */
    document?: WakeLockDocumentLike | null;
}

/**
 * ブラウザの navigator.wakeLock を安全に取り出す。
 * @return WakeLockLike | null 非対応なら null
 */
export function getBrowserWakeLock(): WakeLockLike | null {
    if (typeof navigator === 'undefined') return null;
    const wakeLock = (navigator as { wakeLock?: unknown }).wakeLock as WakeLockLike | undefined;
    return wakeLock !== undefined && wakeLock !== null && typeof wakeLock.request === 'function' ? wakeLock : null;
}

export default class WakeLockController {
    private readonly wakeLock: WakeLockLike | null;
    private readonly doc: WakeLockDocumentLike | null;
    private readonly enabled: boolean;
    private sentinel: WakeLockSentinelLike | null = null;
    // 再生中かどうか (前面に戻ったときに再取得するかの判断に使う)
    private wantsLock = false;
    // 要求の世代。解放後に遅れて届いた request の結果を捨てるために使う
    private requestGeneration = 0;
    private disposed = false;

    private readonly onVisibilityChange = (): void => {
        if (this.doc === null) return;
        if (this.doc.visibilityState === 'hidden') {
            // 非表示ではロックを持たせない (ブラウザも外すが、明示して状態を揃える)
            void this.releaseSentinel();
            return;
        }
        if (this.wantsLock === true) void this.acquire();
    };

    /**
     * 監視を開始する。ネイティブ・wakeLock 無しでは何もしない
     * @param options 生成オプション
     */
    constructor(options: WakeLockControllerOptions) {
        this.wakeLock = options.wakeLock ?? null;
        this.doc = options.document ?? null;
        this.enabled = options.isNative !== true && this.wakeLock !== null;
        if (this.enabled === true && this.doc !== null) {
            this.doc.addEventListener('visibilitychange', this.onVisibilityChange);
        }
    }

    /** 利用可能 (非ネイティブかつ wakeLock がある) かどうか */
    public isEnabled(): boolean {
        return this.enabled === true && this.disposed === false;
    }

    /** 今ロックを保持しているか */
    public isHeld(): boolean {
        return this.sentinel !== null && this.sentinel.released !== true;
    }

    /**
     * 再生状態に合わせてロックを取得・解放する
     * @param playing 再生中なら true
     */
    public setPlaying(playing: boolean): void {
        if (this.isEnabled() === false) return;
        this.wantsLock = playing === true;
        if (this.wantsLock === true) {
            void this.acquire();
        } else {
            void this.releaseSentinel();
        }
    }

    /**
     * 監視を止め、ロックを解放する。何度呼んでも安全
     */
    public dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.wantsLock = false;
        if (this.doc !== null) this.doc.removeEventListener('visibilitychange', this.onVisibilityChange);
        void this.releaseSentinel();
    }

    /**
     * ロックを取得する。非表示中・取得中・取得済みのときは何もしない
     */
    private async acquire(): Promise<void> {
        if (this.wakeLock === null || this.isEnabled() === false) return;
        if (this.doc !== null && this.doc.visibilityState === 'hidden') return;
        if (this.isHeld() === true) return;

        const generation = ++this.requestGeneration;
        try {
            const sentinel = await this.wakeLock.request('screen');
            // 取得待ち中に一時停止・非表示・破棄が起きたら、すぐ解放する
            if (generation !== this.requestGeneration || this.wantsLock === false || this.disposed === true) {
                await sentinel.release().catch(() => undefined);
                return;
            }
            this.sentinel = sentinel;
        } catch {
            // 権限拒否・非表示による失敗は再生を妨げない (次の再生開始や前面復帰で再試行する)
        }
    }

    /**
     * 保持しているロックを解放し、要求中のものも無効にする
     */
    private async releaseSentinel(): Promise<void> {
        this.requestGeneration++;
        const sentinel = this.sentinel;
        this.sentinel = null;
        if (sentinel === null || sentinel.released === true) return;
        await sentinel.release().catch(() => undefined);
    }
}
