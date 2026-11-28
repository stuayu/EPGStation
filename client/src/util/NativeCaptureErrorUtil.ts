/**
 * キャプチャ失敗の例外から利用者に出す理由の文言を決める。
 * 既知の文言に一致しない場合は例外の内容をそのまま返す。
 * @param error 捕まえた例外 (任意の値)
 * @return 理由の文言
 */
export function describeCaptureError(error: unknown): string {
    const details =
        error !== null && typeof error === 'object'
            ? `${'code' in error ? String(error.code) + ': ' : ''}${'message' in error ? String(error.message) : String(error)}`
            : String(error);

    if (/NOT_READY/i.test(details)) return '映像の準備ができていません';
    if (/permission|denied|権限/i.test(details)) return '写真へのアクセスが許可されていません';
    if (/pixelcopy/i.test(details)) return '映像フレームの取得に失敗しました';

    return details;
}
