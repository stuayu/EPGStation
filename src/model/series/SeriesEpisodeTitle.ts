/**
 * 録画に表示するサブタイトルを決める。
 *
 * 放送予定のサブタイトルは放送局ごとの放送回 (SeriesBroadcast.subTitle) にだけ保存する。
 * 話数共通のタイトル (SeriesEpisode.title) は作品辞書由来の値だけを持つため、別局の録画へ
 * 自局の放送予定の文言が話数共通のものとして出ることは無い。
 * 表示では当該放送回のサブタイトルを優先し、無ければ話数共通のタイトルを使う。
 * @param broadcastSubTitle: string | null | undefined 当該放送回のサブタイトル (放送回が無い録画は null)
 * @param episodeTitle: string | null | undefined 話数共通のサブタイトル (作品辞書由来)
 * @return string | null 表示するサブタイトル。どちらも無ければ null
 */
export function resolveEpisodeDisplayTitle(
    broadcastSubTitle: string | null | undefined,
    episodeTitle: string | null | undefined,
): string | null {
    if (typeof broadcastSubTitle === 'string' && broadcastSubTitle !== '') return broadcastSubTitle;

    return typeof episodeTitle === 'string' && episodeTitle !== '' ? episodeTitle : null;
}
