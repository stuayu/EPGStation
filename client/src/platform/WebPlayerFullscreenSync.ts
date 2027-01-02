/**
 * Web プレイヤーの全画面の出入りを、アプリのネイティブ側へ伝える。変化したときだけ呼ぶ。
 *
 * - Android: WebView は要素の全画面表示を端末へ反映しない (Capacitor が全画面要求を取り消す) ため、
 *   システムバーと画面の向きをネイティブで切り替える
 * - iOS: 要素の全画面表示は効くが、全画面中に端末を回すと外れて CSS の全画面表示だけが残り、
 *   セーフエリアの外側に WebView の背景色 (白) が見える。向きとバーは変えず、その色だけを黒にする
 *
 * @param os 実行環境。android / ios 以外では何もしない
 * @param apply ネイティブへの反映
 * @return 現在の全画面状態を渡す関数。画面を離れるときは false を渡す
 */
export const createWebPlayerFullscreenSync = (os: string, apply: (enabled: boolean, backgroundOnly: boolean) => void): ((isFullscreen: boolean) => void) => {
    let applied = false;

    return (isFullscreen: boolean): void => {
        if ((os !== 'android' && os !== 'ios') || isFullscreen === applied) return;
        applied = isFullscreen;
        apply(isFullscreen, os === 'ios');
    };
};
