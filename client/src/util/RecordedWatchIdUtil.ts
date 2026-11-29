/**
 * ルートパラメータや URL クエリの ID (正の整数) を読む。
 * 数字以外・小数・0 以下・安全な整数の範囲外は null (NaN を URL へ流さない)。
 * @param value: unknown ルートパラメータ・クエリの値
 * @return number | null 正の整数 ID。不正なら null
 */
export function parsePositiveIdParam(value: unknown): number | null {
    let text: string;
    if (typeof value === 'number') {
        text = String(value);
    } else if (typeof value === 'string') {
        text = value.trim();
    } else {
        return null;
    }
    if (!/^[0-9]+$/.test(text)) return null;
    const id = Number(text);

    return Number.isSafeInteger(id) && id > 0 ? id : null;
}
