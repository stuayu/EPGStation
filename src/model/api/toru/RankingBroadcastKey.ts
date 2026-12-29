import Program from '../../../db/entities/Program';
import { normalizeToruProgramText } from '../../torne/ToruProgramKey';

/**
 * 同時放送 (局をまたいで同じ番組が流れること) の判定キーを返す。
 * ランキングの局間集約 (ToruApiModel) と番組詳細の同時放送候補 (ProgramAlternativesApiModel) で共通に使い、両者の結果を一致させる。
 * 説明がある番組は、全国のトル数合算 (ToruProgramKey) と同じく番組名 ([字] などの記号を除く)・説明・開始・終了で判定する。
 * 詳細やジャンルは局ごとに書き方が違うので見ない。
 * 説明が無い番組は詳細まで一致するものだけをまとめ、説明と詳細が両方とも空なら番組 ID だけのキーにして集約しない。
 * @param program 判定する番組
 * @return 同じ文字列なら同時放送とみなすキー
 */
export function rankingBroadcastKey(program: Program): string {
    const description = normalizeToruProgramText(program.description ?? '');
    if (description !== '') {
        return JSON.stringify([normalizeToruProgramText(program.name), description, program.startAt, program.endAt]);
    }
    const extended = normalizeBroadcastText(program.extended ?? '');
    if (extended === '') return JSON.stringify([program.id]);
    return JSON.stringify([normalizeBroadcastText(program.name), '', extended, program.startAt, program.endAt]);
}

/**
 * 判定用に文字列を揃える (全角半角・連続する空白・前後の空白の差を無視する)
 * @param value 揃える文字列
 * @return 揃えた文字列
 */
export function normalizeBroadcastText(value: string): string {
    return value.normalize('NFKC').replace(/\s+/g, ' ').trim();
}
