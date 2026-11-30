/** ネイティブ映像を置く矩形 (CSS px) */
export interface NativeRectValue {
    x: number;
    y: number;
    width: number;
    height: number;
}

/** 位置だけが変わる (祖先の移動・アニメーション) を拾うための定期確認の間隔 */
export const NATIVE_RECT_POLL_INTERVAL_MS = 250;

/**
 * 2 つの矩形が同じか。小数の揺れ (0.5px 未満) は同じとみなし、無駄な矩形通知を減らす。
 * @param a 比較元 (null は未送信)
 * @param b 比較先
 * @return 同じなら true
 */
export function isSameNativeRect(a: NativeRectValue | null, b: NativeRectValue): boolean {
    if (a === null) return false;
    const EPS = 0.5;
    return Math.abs(a.x - b.x) < EPS && Math.abs(a.y - b.y) < EPS && Math.abs(a.width - b.width) < EPS && Math.abs(a.height - b.height) < EPS;
}

/**
 * placeholder の位置・大きさを追い、ネイティブ側へ矩形を通知する。
 *
 * 通知の契機:
 * - ResizeObserver (placeholder の大きさ変化)
 * - scroll / resize / orientationchange / transitionend (祖先の移動・アニメーション完了)
 * - 定期確認 (NATIVE_RECT_POLL_INTERVAL_MS): 位置だけが動く変化は RO が拾えないため、前回送った矩形と違うときだけ送る
 *
 * 位置だけ動いたのに通知しないと、映像が古い座標に残り、placeholder の外 (黒い背景) が見える。
 */
export default class NativeRectTracker {
    private resizeObserver: ResizeObserver | null = null;
    private frameId: number | null = null;
    private pollId: number | null = null;
    private active = false;
    private lastSent: NativeRectValue | null = null;

    /**
     * @param getTarget 矩形を測る要素。無ければ null
     * @param apply 測った矩形をネイティブ側へ渡す
     */
    constructor(
        private readonly getTarget: () => HTMLElement | null,
        private readonly apply: (rect: NativeRectValue) => Promise<void>,
    ) {}

    /** 監視を始める。二重に呼んでも監視は 1 組だけ */
    public start(): void {
        if (this.active === true) return;
        this.active = true;
        this.resizeObserver = new ResizeObserver(this.onChange);
        const target = this.getTarget();
        if (target !== null) this.resizeObserver.observe(target);
        window.addEventListener('scroll', this.onChange, true);
        window.addEventListener('resize', this.onChange);
        window.addEventListener('orientationchange', this.onChange);
        document.addEventListener('transitionend', this.onChange, true);
        document.addEventListener('animationend', this.onChange, true);
        this.pollId = window.setInterval(this.poll, NATIVE_RECT_POLL_INTERVAL_MS);
    }

    /** 監視を止め、次のフレームの予約も取り消す */
    public stop(): void {
        this.active = false;
        this.resizeObserver?.disconnect();
        this.resizeObserver = null;
        window.removeEventListener('scroll', this.onChange, true);
        window.removeEventListener('resize', this.onChange);
        window.removeEventListener('orientationchange', this.onChange);
        document.removeEventListener('transitionend', this.onChange, true);
        document.removeEventListener('animationend', this.onChange, true);
        if (this.pollId !== null) {
            window.clearInterval(this.pollId);
            this.pollId = null;
        }
        if (this.frameId !== null) {
            window.cancelAnimationFrame(this.frameId);
            this.frameId = null;
        }
        this.lastSent = null;
    }

    /** 矩形の通知を次のフレームに予約する。予約済みなら何もしない */
    public schedule(): void {
        if (this.frameId !== null || this.active === false) return;
        this.frameId = window.requestAnimationFrame(this.flush);
    }

    /**
     * 現在の矩形を必ず送る (前回と同じでも送る)。プレイヤーの読み込み直前に呼び、
     * 映像を載せる位置をネイティブ側へ確実に渡してから再生を始めるために使う。
     * @return 通知が終わるまで待つ Promise (対象が無いときは何もしない)
     */
    public async resend(): Promise<void> {
        if (this.active === false) return;
        const rect = this.measure();
        if (rect === null) return;
        this.lastSent = rect;
        await this.apply(rect);
    }

    private readonly onChange = (): void => {
        this.schedule();
    };

    /** 定期確認。位置・大きさが前回送った値と違うときだけ送る */
    private readonly poll = (): void => {
        const rect = this.measure();
        if (rect === null || isSameNativeRect(this.lastSent, rect)) return;
        this.send(rect);
    };

    private readonly flush = (): void => {
        this.frameId = null;
        const rect = this.measure();
        if (rect === null || isSameNativeRect(this.lastSent, rect)) return;
        this.send(rect);
    };

    private measure(): NativeRectValue | null {
        if (this.active === false) return null;
        const target = this.getTarget();
        if (target === null) return null;
        const rect = target.getBoundingClientRect();

        return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
    }

    private send(rect: NativeRectValue): void {
        this.lastSent = rect;
        this.apply(rect).catch(err => console.error(err));
    }
}
