import { CanvasProvider, CanvasProviderOption } from 'aribb24.js';
import { decodeBase64, extractPrivPayloads, NativeSubtitleCueStore, parseId3PrivPayload } from './NativeSubtitleCueStore';

/** サーバーが ARIB 字幕の PES を入れる ID3 PRIV の owner */
export const ARIB_SUBTITLE_OWNER = 'aribb24.js';

/**
 * ネイティブ映像 (WebView の背面) の上へ、ARIB 字幕を canvas で重ねて描く。
 * ネイティブプレイヤーは <video> を持たないため、aribb24.js の CanvasRenderer (video の textTrack に頼る) は使えない。
 * 代わりに、ネイティブが渡した ID3 PRIV (timed metadata) から字幕を取り出して持ち、
 * 再生時刻に合う字幕を aribb24.js の CanvasProvider で描く。
 */
export default class NativeSubtitleRenderer {
    private readonly store = new NativeSubtitleCueStore();
    private drawn: Uint8Array | null = null;
    private drawnSize = '';

    /**
     * @param canvas 字幕を描く canvas (映像と同じ矩形に重ねる)
     * @param option aribb24.js の描画設定 (フォント・縁取りなど)
     */
    public constructor(
        private readonly canvas: HTMLCanvasElement,
        private readonly option: CanvasProviderOption,
    ) {}

    /**
     * ネイティブから届いた timed metadata (ID3 PRIV の中身) を字幕として取り込む。
     * @param time 字幕の表示開始時刻 (ネイティブ映像の再生時刻、秒)
     * @param base64 PRIV フレームの中身 (owner + 0x00 + PES) の base64
     * @return 字幕の配信 (owner が aribb24.js の PRIV) だったら true。表示する字幕が無い管理データでも true
     */
    public push(time: number, base64: string): boolean {
        const bytes = decodeBase64(base64);
        if (bytes === null) return false;
        let isSubtitleStream = false;
        for (const payload of extractPrivPayloads(bytes)) {
            const priv = parseId3PrivPayload(payload);
            if (priv === null || priv.owner !== ARIB_SUBTITLE_OWNER) continue;
            // 字幕を表示していない間の管理データも届く。字幕の配信があるかの判断には、これも含める
            isSubtitleStream = true;
            if (!CanvasProvider.detect(priv.data, this.option)) continue;

            // 終了時刻は、描画した結果が持つ表示時間 (指定が無ければ次の字幕まで) から求める
            const estimate = new CanvasProvider(priv.data, time).render({ ...this.option, width: undefined, height: undefined, canvas: undefined });
            if (estimate === null) continue;
            const end = Number.isFinite(estimate.endTime) ? estimate.endTime : Number.MAX_SAFE_INTEGER;
            this.store.add({ start: time, end, data: priv.data });
        }

        return isSubtitleStream;
    }

    /**
     * 再生時刻に合わせて字幕を描き直す。表示すべき字幕が変わった・canvas の大きさが変わったときだけ描く。
     * @param time 再生時刻 (秒)
     * @param visible 字幕を表示するか
     */
    public update(time: number, visible: boolean): void {
        const cue = visible ? this.store.activeAt(time) : null;
        const size = `${this.canvas.width}x${this.canvas.height}`;
        const data = cue === null ? null : cue.data;
        if (data === this.drawn && size === this.drawnSize) return;
        this.drawn = data;
        this.drawnSize = size;
        const context = this.canvas.getContext('2d');
        context?.clearRect(0, 0, this.canvas.width, this.canvas.height);
        if (cue === null) return;
        new CanvasProvider(cue.data, cue.start).render({ ...this.option, canvas: this.canvas, width: this.canvas.width, height: this.canvas.height });
    }

    /** 時刻の基準が変わった (配信の作り直し・シーク) ので、持っている字幕を捨てる */
    public reset(): void {
        this.store.clear();
        this.drawn = null;
        this.canvas.getContext('2d')?.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }

    /** 古い字幕を捨てる */
    public prune(time: number): void {
        this.store.prune(time);
    }
}
