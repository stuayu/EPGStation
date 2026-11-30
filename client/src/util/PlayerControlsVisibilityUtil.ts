/**
 * 操作 UI (再生バーの上に出す詳細統計ボタンなど) の表示判定。
 * 表示状態の正は VideoContainer の controlsVisible。DPlayer は player.controller.isShow()、
 * ネイティブは NativeVideo の controlsVisibleChange から同じ値を受け取る。
 */

/** 操作 UI を実際に出す条件の入力 */
export interface PlayerControlsSurfaceInput {
    /** プレイヤーの操作バーが見えているか (controlsVisible) */
    controlsVisible: boolean;
    /** 詳細統計パネルを開いているか。開いている間は閉じられるよう表示を維持する */
    statsPanelOpen: boolean;
    /** 操作 UI の中にキーボードフォーカスがあるか。フォーカス保持中は隠さない */
    focusWithin: boolean;
}

/**
 * 操作 UI を表示するかを合成する。統計パネル・フォーカス保持は controlsVisible より優先する。
 * @param input 表示状態の入力
 * @return true なら表示する (opacity ではなく visibility で隠す対象の判定に使う)
 */
export const isPlayerControlsSurfaceVisible = (input: PlayerControlsSurfaceInput): boolean =>
    input.controlsVisible === true || input.statsPanelOpen === true || input.focusWithin === true;

/** 自動非表示を抑止する利用者操作の状態 (いずれか 1 つでも true なら抑止する) */
export interface AutoHideHoldInput {
    /** シークバーをドラッグ中 */
    seeking: boolean;
    /** キーボードフォーカスが操作バー内にある */
    keyboardFocus: boolean;
    /** 画質選択・設定メニュー・音声切替のいずれかを開いている */
    menuOpen: boolean;
    /** 詳細統計パネルを開いている */
    statsPanelOpen: boolean;
    /** 操作バー内で操作 (ポインタ・タッチ) している最中 */
    controlBarInteracting: boolean;
}

/**
 * 自動非表示を抑止すべきか。DPlayer 側の disableAutoHide 等に任せるための判定で、独自タイマーは持たない。
 * @param input 利用者操作の状態
 * @return true なら操作 UI を隠さない
 */
export const shouldHoldControlsVisible = (input: AutoHideHoldInput): boolean =>
    input.seeking === true ||
    input.keyboardFocus === true ||
    input.menuOpen === true ||
    input.statsPanelOpen === true ||
    input.controlBarInteracting === true;

/**
 * DPlayer の controller から操作バーの表示状態を読む。取れない (未生成・API 無し・例外) ときは null。
 * 推測で true/false に倒さない。
 * @param controller DPlayer の player.controller
 * @return boolean | null
 */
export const readDPlayerControllerShown = (controller: unknown): boolean | null => {
    if (controller === null || typeof controller !== 'object') return null;
    const isShow = (controller as { isShow?: unknown }).isShow;
    if (typeof isShow !== 'function') return null;
    try {
        const shown = (isShow as () => unknown).call(controller);
        return typeof shown === 'boolean' ? shown : null;
    } catch {
        return null;
    }
};

/**
 * 操作バーの監視 (DPlayer の MutationObserver) を外すとき、表示状態 (controlsVisible) を表示へ戻すか。
 * 監視を持っていたときだけ戻す。ネイティブは監視を持たず NativeVideo の controlsVisibleChange が状態の正なので、
 * 毎秒の診断 tick から戻すと NativeVideo が隠した左上の操作 UI (詳細統計ボタン) が再表示されてしまう。
 * @param hadObserver 外す前に監視を持っていたか
 * @return true なら controlsVisible を true へ戻す
 */
export const shouldRestoreControlsVisibleOnDisconnect = (hadObserver: boolean): boolean => hadObserver === true;
