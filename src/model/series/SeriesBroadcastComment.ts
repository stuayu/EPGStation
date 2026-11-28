/**
 * 放送回コメントの表示値を決める入力 (SeriesBroadcast の該当カラム)
 */
export interface BroadcastCommentSource {
    // しょぼいカレンダーの ProgComment 由来
    comment: string | null;
    // 手動で書いた値 (manualLock が true のときだけ採用する)
    manualComment: string | null;
    // SQLite / MySQL の真偽値は 0 / 1 で返るため boolean | number を受ける
    manualLock: boolean | number | null;
}

/**
 * 録画に表示する放送回コメントを決める。
 * 手動確定 (manualLock) かつ手動コメントが空でないときは手動の値を、それ以外は放送予定の ProgComment を返す。
 * 放送回が無い録画 (系列キー局の代用・遅れ放送など) は呼び出し側で null のまま扱う
 * @param source: BroadcastCommentSource
 * @return string | null
 */
export function resolveBroadcastComment(source: BroadcastCommentSource): string | null {
    if (
        Boolean(source.manualLock) === true &&
        typeof source.manualComment === 'string' &&
        source.manualComment !== ''
    ) {
        return source.manualComment;
    }

    return typeof source.comment === 'string' && source.comment !== '' ? source.comment : null;
}
