/**
 * ピクチャーインピクチャー (PiP) の判定と表示の純粋関数。Capacitor などのネイティブ依存を持たないので、Node の単体テストから直接読み込める。
 */

/** PiP 中であることを示す、html 要素に付けるクラス名 */
export const PIP_ACTIVE_CLASS = 'app-pip-active';

/**
 * ネイティブの `pip` イベントの値から PiP 中かどうかを取り出す。
 * `{ active: true }` だけを PiP 中とみなし、形式が違う値はすべて PiP 外として扱う (誤って映像を全面化しないため)。
 * @param data: unknown イベントの値
 * @return boolean PiP 中なら true
 */
export function parsePictureInPictureActive(data: unknown): boolean {
    if (typeof data !== 'object' || data === null) return false;

    return (data as { active?: unknown }).active === true;
}

/**
 * PiP 中のクラスを要素へ付ける、または外す。
 * @param element: { classList: { add(name: string): void; remove(name: string): void } } 対象の要素 (html 要素)
 * @param active: boolean PiP 中か
 */
export function setPictureInPictureClass(element: { classList: { add(name: string): void; remove(name: string): void } }, active: boolean): void {
    if (active) {
        element.classList.add(PIP_ACTIVE_CLASS);
    } else {
        element.classList.remove(PIP_ACTIVE_CLASS);
    }
}
