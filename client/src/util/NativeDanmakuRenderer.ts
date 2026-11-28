import type { JikkyoComment } from './JikkyoCommentClient';

/** contain 表示の映像に対応する canvas 上の矩形 (canvas ピクセル単位)。 */
export function getNativeCaptureSourceRect(canvasWidth: number, canvasHeight: number, videoWidth: number, videoHeight: number): { x: number; y: number; width: number; height: number } {
    if (canvasWidth <= 0 || canvasHeight <= 0 || videoWidth <= 0 || videoHeight <= 0) throw new Error('キャプチャのサイズが不正です');
    const scale = Math.min(canvasWidth / videoWidth, canvasHeight / videoHeight);
    const width = videoWidth * scale;
    const height = videoHeight * scale;
    return { x: (canvasWidth - width) / 2, y: (canvasHeight - height) / 2, width, height };
}

/** 指定再生時刻に表示されている項目を選ぶ。 */
export function commentsVisibleAt<T extends { startedAt: number }>(items: T[], now: number, duration: number): T[] {
    return items.filter(item => now >= item.startedAt && now - item.startedAt < duration);
}

/** 上限を超えた分だけ先頭から捨てた新しい配列を返す。 */
export function boundedEnqueue<T>(queue: T[], item: T, limit: number): T[] {
    return limit <= 0 ? [] : [...queue, item].slice(-limit);
}

/** 指定した再生経過時間におけるコメントの左端。 */
export function calculateDanmakuX(type: JikkyoComment['type'], width: number, textWidth: number, elapsed: number, duration: number): number {
    if (type !== 'right') return (width - textWidth) / 2;
    const progress = Math.max(0, Math.min(1, elapsed / duration));
    return width - (width + textWidth) * progress;
}

/** 空いている行を優先し、満杯なら最初に解放される行を返す。 */
export function chooseDanmakuLane(availableAt: number[], now: number): number {
    if (availableAt.length === 0) return 0;
    const free = availableAt.findIndex(value => value <= now);
    if (free !== -1) return free;
    return availableAt.indexOf(Math.min(...availableAt));
}

interface VisibleComment {
    comment: JikkyoComment;
    startedAt: number;
    lane: number;
    fontSize: number;
    textWidth: number;
}

/** ネイティブ映像の上に単一 canvas で実況を描画する。時計の単位は秒。 */
export default class NativeDanmakuRenderer {
    private static readonly MAX_VISIBLE = 80;
    private static readonly MAX_QUEUE = 300;
    private static readonly DURATION = 4;
    private static readonly ROW_HEIGHT = 36;
    private readonly context: CanvasRenderingContext2D | null;
    private queue: JikkyoComment[] = [];
    private visible: VisibleComment[] = [];
    private history: VisibleComment[] = [];
    private playing = false;
    private frame: number | null = null;
    private disposed = false;

    constructor(private readonly canvas: HTMLCanvasElement, private readonly getClock: () => number) {
        this.context = canvas.getContext('2d');
        document.addEventListener('visibilitychange', this.onVisibilityChange);
    }

    /** コメントを待ち行列へ加える。 */
    public enqueue(comment: JikkyoComment): void {
        if (this.disposed) return;
        this.queue = boundedEnqueue(this.queue, comment, NativeDanmakuRenderer.MAX_QUEUE);
        this.schedule();
    }

    /** 再生中だけアニメーションを動かす。 */
    public setPlaying(playing: boolean): void {
        this.playing = playing;
        if (!playing) this.cancelFrame();
        else this.schedule();
    }

    /** 待ち行列と描画を消去する。 */
    public clear(): void {
        this.queue = [];
        this.visible = [];
        this.history = [];
        this.cancelFrame();
        this.context?.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }

    /** イベント購読と描画を解放する。 */
    public dispose(): void {
        this.disposed = true;
        document.removeEventListener('visibilitychange', this.onVisibilityChange);
        this.clear();
    }

    /** 指定時刻のコメントを描画した canvas を作る。 */
    public captureAt(time: number): HTMLCanvasElement {
        const result = document.createElement('canvas');
        result.width = this.canvas.width;
        result.height = this.canvas.height;
        const context = result.getContext('2d');
        if (context === null) throw new Error('弾幕を合成できません');
        const rect = this.canvas.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) throw new Error('弾幕の表示サイズが不正です');
        context.setTransform(result.width / rect.width, 0, 0, result.height / rect.height, 0, 0);
        this.paint(context, rect.width, rect.height, time, [...this.history, ...this.visible]);
        return result;
    }

    private paint(context: CanvasRenderingContext2D, width: number, height: number, now: number, items: VisibleComment[]): void {
        context.textBaseline = 'top';
        context.lineJoin = 'round';
        for (const item of commentsVisibleAt(items, now, NativeDanmakuRenderer.DURATION)) {
            context.font = `bold ${item.fontSize}px sans-serif`;
            context.lineWidth = Math.max(2, item.fontSize / 10);
            context.strokeStyle = '#000000';
            context.fillStyle = item.comment.color;
            const x = calculateDanmakuX(item.comment.type, width, item.textWidth, now - item.startedAt, NativeDanmakuRenderer.DURATION);
            const y = item.comment.type === 'bottom' ? Math.max(0, height - (item.lane + 1) * NativeDanmakuRenderer.ROW_HEIGHT) : item.lane * NativeDanmakuRenderer.ROW_HEIGHT;
            context.strokeText(item.comment.text, x, y);
            context.fillText(item.comment.text, x, y);
        }
    }

    private readonly onVisibilityChange = (): void => {
        if (document.hidden) this.cancelFrame();
        else this.schedule();
    };

    private cancelFrame(): void {
        if (this.frame !== null) cancelAnimationFrame(this.frame);
        this.frame = null;
    }

    private schedule(): void {
        if (this.disposed || !this.playing || document.hidden || this.frame !== null || (this.queue.length === 0 && this.visible.length === 0)) return;
        this.frame = requestAnimationFrame(this.draw);
    }

    private readonly draw = (): void => {
        this.frame = null;
        if (!this.playing || document.hidden || this.context === null) return;
        const context = this.context;
        const rect = this.canvas.getBoundingClientRect();
        const width = Math.max(1, rect.width);
        const height = Math.max(1, rect.height);
        const ratio = window.devicePixelRatio || 1;
        const pixelWidth = Math.round(width * ratio);
        const pixelHeight = Math.round(height * ratio);
        if (this.canvas.width !== pixelWidth || this.canvas.height !== pixelHeight) {
            this.canvas.width = pixelWidth;
            this.canvas.height = pixelHeight;
        }
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        context.clearRect(0, 0, width, height);
        const now = this.getClock();
        const expired = this.visible.filter(item => now - item.startedAt >= NativeDanmakuRenderer.DURATION);
        this.history = [...this.history, ...expired].filter(item => now - item.startedAt < NativeDanmakuRenderer.DURATION + 5);
        this.visible = commentsVisibleAt(this.visible, now, NativeDanmakuRenderer.DURATION);
        const rows = Math.max(1, Math.floor(height / NativeDanmakuRenderer.ROW_HEIGHT));
        while (this.queue.length > 0 && this.visible.length < NativeDanmakuRenderer.MAX_VISIBLE) {
            const comment = this.queue.shift()!;
            const fontSize = comment.size === 'big' ? 32 : comment.size === 'small' ? 18 : 25;
            context.font = `bold ${fontSize}px sans-serif`;
            const textWidth = context.measureText(comment.text).width;
            const availableAt = Array<number>(rows).fill(0);
            for (const item of this.visible) {
                if (item.comment.type !== comment.type || item.lane >= rows) continue;
                const duration = item.comment.type === 'right' ? NativeDanmakuRenderer.DURATION * Math.min(1, (item.textWidth + 20) / (width + item.textWidth)) : NativeDanmakuRenderer.DURATION;
                availableAt[item.lane] = Math.max(availableAt[item.lane], item.startedAt + duration);
            }
            this.visible.push({ comment, startedAt: now, lane: chooseDanmakuLane(availableAt, now), fontSize, textWidth });
        }
        this.paint(context, width, height, now, this.visible);
        this.schedule();
    };
}
