/**
 * データ放送 (BML) が必要とする、プレイヤー側の最小限の窓口。
 * DataBroadcastingManager は DPlayer の DOM に直接介入するが、使うのは次の 3 つだけ。
 * - `template.videoWrap`: BML ブラウザを入れる要素 (先頭へ挿入する)
 * - `template.videoWrapAspect`: 映像 (と字幕・実況) を載せた要素。BML 画面の「映像枠」へ丸ごと移して縮小表示し、閉じると元へ戻す
 * - `on` / `off`: 再生状態の変化 (時計の再送のきっかけ)
 * DPlayer と同じ形にそろえておけば、BML の実装は両方で共通に使える。
 */
export interface DataBroadcastingPlayer {
    template: {
        videoWrap: HTMLElement;
        videoWrapAspect: HTMLElement;
    };
    on(name: string, callback: () => void): void;
    off(name: string, callback: () => void): void;
}

/**
 * ネイティブプレイヤー (映像は WebView の背面) 用の DataBroadcastingPlayer。
 * 映像の位置は、映像枠の要素 (videoWrapAspect) に入れた placeholder の矩形をネイティブ側へ送ることで決まる。
 * BML が videoWrapAspect を自分の映像枠へ移すと、placeholder の矩形が変わり、ネイティブ映像も追従する。
 */
export default class NativeBmlHost implements DataBroadcastingPlayer {
    private readonly handlers = new Map<string, Set<() => void>>();

    public constructor(
        videoWrap: HTMLElement,
        videoWrapAspect: HTMLElement,
    ) {
        this.template = { videoWrap, videoWrapAspect };
    }

    public readonly template: { videoWrap: HTMLElement; videoWrapAspect: HTMLElement };

    public on(name: string, callback: () => void): void {
        let set = this.handlers.get(name);
        if (set === undefined) {
            set = new Set();
            this.handlers.set(name, set);
        }
        set.add(callback);
    }

    public off(name: string, callback: () => void): void {
        this.handlers.get(name)?.delete(callback);
    }

    /** 再生状態が変わったことを、購読している BML へ知らせる */
    public emit(name: string): void {
        for (const callback of [...(this.handlers.get(name) ?? [])]) callback();
    }

    /** 購読をすべて外す */
    public dispose(): void {
        this.handlers.clear();
    }
}

/** ネイティブプレイヤーでのデータ放送 (実験的) を使うかの端末設定 (localStorage)。既定はオフ */
export const NATIVE_DATA_BROADCASTING_STORAGE_KEY = 'epgstation.native.dataBroadcasting';

/**
 * ネイティブプレイヤーでデータ放送を使う設定になっているか。
 * ネイティブ映像は WebView の背面にあり、BML の背景・映像枠の切り抜きとの重なりが端末・番組で変わるため、
 * 実機での検証が終わるまでは実験機能として、明示的に有効にした端末だけで使う (無効なら操作バーのボタンも出さない)。
 * @return 有効なら true。localStorage が使えない・未設定なら false
 */
export function isNativeDataBroadcastingEnabled(): boolean {
    try {
        return localStorage.getItem(NATIVE_DATA_BROADCASTING_STORAGE_KEY) === 'true';
    } catch (_err) {
        return false;
    }
}
