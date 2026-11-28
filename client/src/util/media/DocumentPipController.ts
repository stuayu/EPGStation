/**
 * Document Picture-in-Picture: 映像要素と字幕・実況レイヤーを PiP 窓へ移し、終了時に元の DOM 位置へ戻す
 *
 * 方針:
 * - documentPictureInPicture が無い・ネイティブ実行・データ放送表示中は開かない (呼び出し側は既存の Video PiP を使う)
 * - 移動するのは呼び出し側が渡す「レイヤー」要素だけ。コントローラー (操作バー) は元の窓に残る
 * - 要素を移すと DOM 上の位置を失うため、同じ長さのプレースホルダを残し、閉じたら元の位置へ戻す
 * - BML (データ放送) は映像要素を自分の中へ物理的に移すため、その間は isBlocked で開かせない
 */

/** documentPictureInPicture.requestWindow の引数 */
export interface DocumentPipRequestOptions {
    width?: number;
    height?: number;
}

/** documentPictureInPicture の必要な部分 */
export interface DocumentPictureInPictureApiLike {
    requestWindow(options?: DocumentPipRequestOptions): Promise<Window>;
}

/** 移動の対象。映像要素を含むレイヤー (例: .dplayer-video-wrap / .dplayer-danmaku) */
export interface DocumentPipOpenRequest {
    layers: HTMLElement[];
    /** 開く前に再生中だったかを見るための映像要素 (移動で一時停止するため、開いた後に再開する) */
    video: HTMLVideoElement | null;
}

export interface DocumentPipControllerOptions {
    isNative: boolean;
    /** documentPictureInPicture。省略 / null なら非対応 */
    api?: DocumentPictureInPictureApiLike | null;
    /** スタイルのコピー元 */
    sourceDocument?: Document | null;
    /** データ放送 (BML) 表示中など、開いてはいけない状態のとき true を返す */
    isBlocked?: () => boolean;
    width?: number;
    height?: number;
    /** PiP 窓が chrome の中の document と入れ替わったとき (開いた: 窓の document / 閉じた: null) に呼ばれる。キー操作の listener を付け替えるため */
    onDocumentChanged?: (doc: Document | null) => void;
    /** PiP 窓が閉じた (ユーザーが閉じた場合を含む) ときに呼ばれる */
    onClosed?: () => void;
}

/** 元の位置へ戻すための記録 */
interface MovedLayer {
    layer: HTMLElement;
    placeholder: HTMLElement;
}

/**
 * ブラウザの documentPictureInPicture を安全に取り出す。
 * @return DocumentPictureInPictureApiLike | null 非対応なら null
 */
export function getBrowserDocumentPictureInPicture(): DocumentPictureInPictureApiLike | null {
    if (typeof window === 'undefined') return null;
    const api = (window as { documentPictureInPicture?: unknown }).documentPictureInPicture as DocumentPictureInPictureApiLike | undefined;
    return api !== undefined && api !== null && typeof api.requestWindow === 'function' ? api : null;
}

export default class DocumentPipController {
    private readonly options: DocumentPipControllerOptions;
    private pipWindow: Window | null = null;
    private moved: MovedLayer[] = [];
    private readonly handlePipHide = (): void => {
        this.restore();
        this.pipWindow = null;
        this.options.onDocumentChanged?.(null);
        this.options.onClosed?.();
    };

    /**
     * @param options 生成オプション
     */
    constructor(options: DocumentPipControllerOptions) {
        this.options = options;
    }

    /** API が使えるか (ネイティブ・非対応は false) */
    public isSupported(): boolean {
        return this.options.isNative !== true && (this.options.api ?? null) !== null;
    }

    /** いま PiP 窓を開いているか */
    public isOpen(): boolean {
        return this.pipWindow !== null;
    }

    /** 新しく開けるか (対応していて、ブロック状態でなく、開いていない) */
    public canOpen(): boolean {
        return this.isSupported() && this.isOpen() === false && this.options.isBlocked?.() !== true;
    }

    /**
     * PiP 窓を開き、レイヤーを移す。失敗・非対応のときは false を返し、呼び出し側が既存の Video PiP を使う
     * @param request 移動するレイヤーと映像要素
     * @return Promise<boolean> 開けたら true
     */
    public async open(request: DocumentPipOpenRequest): Promise<boolean> {
        if (this.isOpen()) return true;
        if (this.canOpen() === false) return false;
        const api = this.options.api ?? null;
        if (api === null) return false;

        let pip: Window;
        try {
            pip = await api.requestWindow({ width: this.options.width ?? 640, height: this.options.height ?? 360 });
        } catch {
            // ユーザー操作の失効・拒否は既存の PiP へ戻す
            return false;
        }
        // 取得待ち中に BML が始まった場合は開かずに閉じる
        if (this.options.isBlocked?.() === true) {
            pip.close();
            return false;
        }

        this.copyStyles(pip.document);
        const wasPlaying = request.video !== null && request.video.paused === false;

        for (const layer of request.layers) {
            if (layer.parentNode === null) continue;
            const placeholder = this.createPlaceholder(layer, pip.document);
            layer.parentNode.insertBefore(placeholder, layer);
            this.moved.push({ layer, placeholder });
            pip.document.body.append(layer);
        }

        this.pipWindow = pip;
        pip.addEventListener('pagehide', this.handlePipHide);
        this.options.onDocumentChanged?.(pip.document);

        // 要素を移すと映像が一時停止することがあるため、元が再生中なら再開する (失敗しても止まったままにする)
        if (wasPlaying === true && request.video !== null) {
            void request.video.play().catch(() => undefined);
        }
        return true;
    }

    /**
     * PiP 窓を閉じ、レイヤーを元の位置へ戻す。開いていなければ何もしない
     */
    public close(): void {
        const pip = this.pipWindow;
        if (pip === null) return;
        this.pipWindow = null;
        pip.removeEventListener('pagehide', this.handlePipHide);
        this.restore();
        this.options.onDocumentChanged?.(null);
        try {
            pip.close();
        } catch {
            // 既に閉じていれば無視する
        }
        this.options.onClosed?.();
    }

    /**
     * 破棄する。開いていれば閉じる。何度呼んでも安全
     */
    public dispose(): void {
        this.close();
    }

    /**
     * 移したレイヤーを、記録したプレースホルダの位置へ戻す (逆順で戻して前後関係を保つ)
     */
    private restore(): void {
        const moved = this.moved;
        this.moved = [];
        for (let i = moved.length - 1; i >= 0; i--) {
            const { layer, placeholder } = moved[i];
            if (placeholder.parentNode !== null) {
                placeholder.parentNode.insertBefore(layer, placeholder);
                placeholder.remove();
            }
        }
    }

    /**
     * 元の位置を埋めるプレースホルダを作る。サイズは移す前の見た目に合わせる
     * @param layer 移すレイヤー
     * @param doc プレースホルダを作る document
     * @return HTMLElement
     */
    private createPlaceholder(layer: HTMLElement, doc: Document): HTMLElement {
        const rect = layer.getBoundingClientRect();
        const placeholder = doc.createElement('div');
        placeholder.className = 'epgs-document-pip-placeholder';
        placeholder.setAttribute('aria-hidden', 'true');
        placeholder.style.width = `${Math.max(0, Math.round(rect.width))}px`;
        placeholder.style.height = `${Math.max(0, Math.round(rect.height))}px`;
        placeholder.style.background = '#000';
        placeholder.style.display = 'flex';
        placeholder.style.alignItems = 'center';
        placeholder.style.justifyContent = 'center';
        placeholder.style.color = '#fff';
        placeholder.style.fontSize = '14px';
        placeholder.textContent = 'ピクチャ・イン・ピクチャで表示中';
        return placeholder;
    }

    /**
     * 元の document のスタイルシートを PiP 窓へコピーする (プレイヤーの見た目を保つ最小限)
     * @param target PiP 窓の document
     */
    private copyStyles(target: Document): void {
        const source = this.options.sourceDocument ?? null;
        if (source !== null) {
            source.querySelectorAll('style, link[rel="stylesheet"]').forEach(node => {
                const copied = node.cloneNode(true) as HTMLElement;
                // PiP 窓の document では相対 URL の基準が元と異なるため、解決済みの絶対 URL へ直す
                if (copied.tagName === 'LINK') (copied as HTMLLinkElement).href = (node as HTMLLinkElement).href;
                target.head.append(copied);
            });
        }
        target.body.style.margin = '0';
        target.body.style.background = '#000';
        target.body.style.overflow = 'hidden';
    }
}
