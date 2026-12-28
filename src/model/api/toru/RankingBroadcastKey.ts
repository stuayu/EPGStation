import Program from '../../../db/entities/Program';

/**
 * 同時放送 (局をまたいで同じ番組が流れること) の判定キーを返す。
 * ランキングの局間集約 (ToruApiModel) と番組詳細の同時放送候補 (ProgramAlternativesApiModel) で共通に使い、両者の結果を一致させる。
 * 番組名・説明・詳細・ジャンル1・開始・終了が一致する番組を同じキーにする。
 * 説明と詳細が両方とも空の番組は、番組 ID だけのキーにして集約しない (説明が無い番組を同じ番組とみなさない)。
 * @param program 判定する番組
 * @return 同じ文字列なら同時放送とみなすキー
 */
export function rankingBroadcastKey(program: Program): string {
    const name = normalizeBroadcastText(program.name);
    const description = normalizeBroadcastText(program.description ?? '');
    const extended = normalizeBroadcastText(program.extended ?? '');
    if (description === '' && extended === '') return JSON.stringify([program.id]);
    return JSON.stringify([name, description, extended, program.genre1, program.startAt, program.endAt]);
}

/**
 * 判定用に文字列を揃える (全角半角・連続する空白・前後の空白の差を無視する)
 * @param value 揃える文字列
 * @return 揃えた文字列
 */
export function normalizeBroadcastText(value: string): string {
    return value.normalize('NFKC').replace(/\s+/g, ' ').trim();
}
