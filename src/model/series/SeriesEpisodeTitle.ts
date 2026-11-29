/**
 * 録画に表示するサブタイトルを決める。
 *
 * 放送予定のサブタイトルは放送局ごとの放送回 (SeriesBroadcast.subTitle) にだけ保存する。
 * 話数共通のタイトル (SeriesEpisode.title) は作品辞書由来の値だけを持つため、別局の録画へ
 * 自局の放送予定の文言が話数共通のものとして出ることは無い。
 * 表示では当該放送回のサブタイトルを優先し、無ければ話数共通のタイトルを使う。
 * 入力は前後の空白を除き、空白だけの値は無いものとして扱う。
 * @param broadcastSubTitle: string | null | undefined 当該放送回のサブタイトル (放送回が無い録画は null)
 * @param episodeTitle: string | null | undefined 話数共通のサブタイトル (作品辞書由来)
 * @return string | null 表示するサブタイトル (trim 済み)。どちらも実質空なら null
 */
export function resolveEpisodeDisplayTitle(
    broadcastSubTitle: string | null | undefined,
    episodeTitle: string | null | undefined,
): string | null {
    return normalizeTitle(broadcastSubTitle) ?? normalizeTitle(episodeTitle);
}

/**
 * タイトルを trim し、実質空なら null にする
 * @param value: string | null | undefined 元の値
 * @return string | null trim 済みの値、または null
 */
function normalizeTitle(value: string | null | undefined): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
}
