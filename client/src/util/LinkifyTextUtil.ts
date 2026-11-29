/** リンク化した本文の 1 区間。text は表示する文字列そのもの (エスケープは描画側の {{ }} が行う) */
export type LinkifySegment = { kind: 'text'; text: string } | { kind: 'link'; text: string; href: string };

/**
 * http / https の URL を含む本文を区間へ分ける。HTML は組み立てない (v-html を使わないため)。
 * URL の終端: 空白・制御文字・非 ASCII (全角文字を含む)・引用符 ' " ・山括弧 < > ・バッククォート・閉じ括弧 ) ] } で切る。
 * 末尾の句読点 (. , ; : ! ?) は URL に含めず、後ろの本文として残す。
 * 区間を連結すると元の本文に戻る (欠落・重複なし)。
 * @param text: string 本文
 * @return LinkifySegment[] 区間の配列
 */
export function linkifyText(text: string): LinkifySegment[] {
    const segments: LinkifySegment[] = [];
    const pattern = /https?:\/\/[^\x00-\x20\x7f-￿"'<>`)\]}]+/gi;
    let cursor = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
        // 直後に次の URL が続く場合 (https://a/1https://b/2) は最初の scheme の位置で切る
        const nextScheme = match[0].slice(1).search(/https?:\/\//i);
        const body = nextScheme >= 0 ? match[0].slice(0, nextScheme + 1) : match[0];
        const trimmed = body.replace(/[.,;:!?]+$/, '');
        pattern.lastIndex = match.index + body.length;
        // 句読点だけを消した結果が scheme のみなら URL ではないので本文のまま残す
        if (trimmed.length <= body.indexOf('://') + 3) continue;
        if (match.index > cursor) segments.push({ kind: 'text', text: text.slice(cursor, match.index) });
        segments.push({ kind: 'link', text: trimmed, href: trimmed });
        cursor = match.index + trimmed.length;
    }
    if (cursor < text.length) segments.push({ kind: 'text', text: text.slice(cursor) });

    return segments;
}
