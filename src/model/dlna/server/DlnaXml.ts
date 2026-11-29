/**
 * XML 1.0 で使えない制御文字を取り除く (タブ・改行・復帰は残す)。
 * XML では実体参照にもできないため、番組名などに紛れた制御文字は落とす
 * @param text: string
 * @return string
 */
export const stripInvalidXmlChars = (text: string): string => {
    // eslint-disable-next-line no-control-regex
    return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '');
};

/**
 * 要素の内容として安全な文字列にする (& < > をエスケープ)
 * @param text: string
 * @return string
 */
export const escapeXmlText = (text: string): string => {
    return stripInvalidXmlChars(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
};

/**
 * 属性値として安全な文字列にする (要素の内容のエスケープに加えて引用符もエスケープ)
 * @param text: string
 * @return string
 */
export const escapeXmlAttribute = (text: string): string => {
    return escapeXmlText(text).replace(/"/g, '&quot;').replace(/'/g, '&apos;');
};
