/** ネイティブ映像を置く矩形 (CSS px) */
export interface NativeRectValue {
    x: number;
    y: number;
    width: number;
    height: number;
}

/**
 * placeholder の位置・大きさの変化を追い、次のフレームで 1 回だけ矩形を通知する。
 * ResizeObserver・scroll・resize・orientationchange を見る。
 */
export default class NativeRectTracker {
    private resizeObserver: ResizeObserver | null = null;
    private frameId: number | null = null;
    private active = false;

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
    }

    /** 監視を止め、次のフレームの予約も取り消す */
    public stop(): void {
        this.active = false;
        this.resizeObserver?.disconnect();
        this.resizeObserver = null;
        window.removeEventListener('scroll', this.onChange, true);
        window.removeEventListener('resize', this.onChange);
        window.removeEventListener('orientationchange', this.onChange);
        if (this.frameId !== null) {
            window.cancelAnimationFrame(this.frameId);
            this.frameId = null;
        }
    }

    /** 矩形の通知を次のフレームに予約する。予約済みなら何もしない */
    public schedule(): void {
        if (this.frameId !== null || this.active === false) return;
        this.frameId = window.requestAnimationFrame(this.flush);
    }

    private readonly onChange = (): void => {
        this.schedule();
    };

    private readonly flush = (): void => {
        this.frameId = null;
        const target = this.getTarget();
        if (target === null || this.active === false) return;
        const rect = target.getBoundingClientRect();
        const value = { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
        this.apply(value).catch(err => console.error(err));
    };
}
