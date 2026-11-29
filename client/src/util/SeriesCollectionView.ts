import * as apid from '../../../api';
import { seriesEpisodeGroupKey } from './SeriesEpisodeGroupKey';

/**
 * シリーズ詳細の収集状況 (ヒートマップ) の表示用の純粋関数。
 * 状態ごとの文言・アイコン・並び・話数の表記・集計の並びをここで決め、画面コンポーネントは並べるだけにする。
 * 色だけで状態を伝えないよう、表示は必ず「アイコン + 文言」を併記する (色は補助)
 */
export type SeriesCollectionState = apid.SeriesCollectionState;
export type SeriesCollectionEpisode = apid.SeriesCollectionEpisode;
export type SeriesCollectionReplacement = apid.SeriesCollectionReplacement;
export type SeriesCollectionSummary = apid.SeriesCollectionSummary;
export type SeriesCollection = apid.SeriesCollection;

/** 集計・凡例の並び順 (正常 → 欠番 → 品質異常 → 未放送 → 不明) */
export const SERIES_COLLECTION_STATE_ORDER: readonly SeriesCollectionState[] = [
    'saved',
    'alternative',
    'quality-issue',
    'missing',
    'not-aired',
    'unknown',
];

const STATE_VIEW: Record<SeriesCollectionState, { label: string; icon: string; description: string }> = {
    saved: { label: '録画あり', icon: 'mdi-check', description: '正常な録画があります' },
    alternative: {
        label: '別放送で補完',
        icon: 'mdi-swap-horizontal',
        description: '品質に問題のある録画もありますが、正常な別の放送の録画があります',
    },
    'quality-issue': {
        label: '品質に問題',
        icon: 'mdi-alert',
        description: '録画はありますが、ドロップ・スクランブル・欠落のいずれかがあります',
    },
    missing: { label: '欠番', icon: 'mdi-close', description: '放送済みと判定できますが、録画がありません' },
    'not-aired': { label: '未放送', icon: 'mdi-clock-outline', description: 'まだ放送されていないと判定できます (欠番にはしません)' },
    unknown: { label: '不明', icon: 'mdi-help', description: '放送状況または録画品質を判定できる情報がありません' },
};

/**
 * 状態の表示名
 * @param state 収集状態
 * @return 表示名
 */
export function seriesCollectionStateLabel(state: SeriesCollectionState): string {
    return STATE_VIEW[state].label;
}

/**
 * 状態のアイコン (Material Design Icons の名前)
 * @param state 収集状態
 * @return アイコン名
 */
export function seriesCollectionStateIcon(state: SeriesCollectionState): string {
    return STATE_VIEW[state].icon;
}

/**
 * 状態の説明文 (凡例・詳細の見出しに使う)
 * @param state 収集状態
 * @return 説明文
 */
export function seriesCollectionStateDescription(state: SeriesCollectionState): string {
    return STATE_VIEW[state].description;
}

/**
 * 複数シーズンがあるか。シーズンが 2 つ以上ある作品では話数の表記にシーズンを付ける
 * @param episodes 話数の枠
 * @return 2 シーズン以上なら true
 */
export function hasMultipleSeasons(episodes: readonly SeriesCollectionEpisode[]): boolean {
    const seasons = new Set<number>();
    for (const episode of episodes) {
        if (episode.seasonNumber !== null) seasons.add(episode.seasonNumber);
    }
    return seasons.size > 1;
}

/**
 * 話数の表示名。話数が不明な枠は「話数不明」、複数シーズンの作品ではシーズンを付ける
 * @param episode 話数の枠
 * @param multiSeason 複数シーズンか
 * @return 表示名 (例: 第3話 / S2 第3話 / 話数不明)
 */
export function seriesCollectionEpisodeLabel(episode: SeriesCollectionEpisode, multiSeason: boolean): string {
    if (episode.episodeNumber === null) return '話数不明';
    const number = `第${episode.episodeNumber}話`;
    return multiSeason && episode.seasonNumber !== null ? `S${episode.seasonNumber} ${number}` : number;
}

/**
 * 話数の枠の録画件数の説明 (録画ファイル数ではなく録画の件数)
 * @param episode 話数の枠
 * @return 例: 録画 2 件 (再生可能 1 件) / 録画なし
 */
export function seriesCollectionRecordingText(episode: SeriesCollectionEpisode): string {
    if (episode.recordedCount === 0) return '録画なし';
    return `録画 ${episode.recordedCount} 件 (再生可能 ${episode.playableCount} 件)`;
}

/**
 * 話数の枠のスクリーンリーダー向けの説明 (色と同じ情報を文字で持つ)
 * @param episode 話数の枠
 * @param multiSeason 複数シーズンか
 * @return 例: 第3話: 欠番、録画なし
 */
export function seriesCollectionAriaLabel(episode: SeriesCollectionEpisode, multiSeason: boolean): string {
    const parts = [`${seriesCollectionEpisodeLabel(episode, multiSeason)}: ${seriesCollectionStateLabel(episode.state)}`];
    parts.push(seriesCollectionRecordingText(episode));
    if (episode.reasons.length > 0) parts.push(episode.reasons[0]);
    return parts.join('、');
}

/**
 * 話数の枠から話数一覧 (SeriesEpisodeList) の展開キーを作る。枠の話数 ID で表示中の一覧を引き、そのグループの episodeGroupKey を返す。
 * 話数 ID が無い枠 (録画のない話数・話数不明)、または絞り込みなどで一覧に無い話数は null
 * @param episode 話数の枠
 * @param episodes 表示中の話数一覧 (放送局の絞り込み後)
 * @return 展開キー (API の episodeGroupKey) または null
 */
export function seriesCollectionEpisodeKey(episode: SeriesCollectionEpisode, episodes: readonly apid.SeriesEpisodeGroup[]): string | null {
    if (episode.episodeId === null) return null;
    const group = episodes.find(row => row.episodeId === episode.episodeId);
    return typeof group === 'undefined' ? null : seriesEpisodeGroupKey(group);
}

/**
 * 画面上で枠を指す安定したキー (再読み込み後も同じ話数を指せるように、シーズンと話数番号から作る)
 * @param episode 話数の枠
 * @return キー
 */
export function seriesCollectionSlotKey(episode: SeriesCollectionEpisode): string {
    return `${episode.seasonNumber ?? 'x'}:${episode.episodeNumber ?? 'unknown'}`;
}

export interface SeriesCollectionSeasonGroup {
    key: string;
    /** 見出し (複数シーズンのときだけ表示する) */
    label: string;
    items: Array<{ episode: SeriesCollectionEpisode; index: number }>;
}

/**
 * 話数の枠をシーズンごとの行に分ける。index は元の配列 (collection.episodes) の位置で、選択と展開の参照に使う
 * @param episodes 話数の枠 (API の並び順のまま)
 * @return シーズンごとの行 (出現順)
 */
export function seriesCollectionSeasonGroups(episodes: readonly SeriesCollectionEpisode[]): SeriesCollectionSeasonGroup[] {
    const groups: SeriesCollectionSeasonGroup[] = [];
    const byKey = new Map<string, SeriesCollectionSeasonGroup>();
    episodes.forEach((episode, index) => {
        const key = episode.seasonNumber === null ? 'unknown' : String(episode.seasonNumber);
        let group = byKey.get(key);
        if (!group) {
            group = {
                key,
                label: episode.seasonNumber === null ? '話数不明' : `S${episode.seasonNumber}`,
                items: [],
            };
            byKey.set(key, group);
            groups.push(group);
        }
        group.items.push({ episode, index });
    });
    return groups;
}

export interface SeriesCollectionSummaryItem {
    state: SeriesCollectionState;
    label: string;
    icon: string;
    count: number;
}

/**
 * 集計の表示行 (凡例と件数を兼ねる)。件数が無い状態は 0 にする
 * @param summary 集計
 * @return 状態の順の表示行
 */
export function seriesCollectionSummaryItems(summary: SeriesCollectionSummary): SeriesCollectionSummaryItem[] {
    return SERIES_COLLECTION_STATE_ORDER.map(state => ({
        state,
        label: seriesCollectionStateLabel(state),
        icon: seriesCollectionStateIcon(state),
        count: summary.counts?.[state] ?? 0,
    }));
}

/**
 * 総話数の表記。不明なら欠番を判定していないことを明示する
 * @param collection 収集状況
 * @return 例: 全 12 話 / 総話数不明 (欠番は既知の録画の範囲で判定)
 */
export function seriesCollectionTotalText(collection: SeriesCollection): string {
    const total = collection.totalEpisodes;
    if (typeof total === 'number' && total > 0) return `全 ${total} 話`;
    return '総話数不明 (欠番は既知の録画の範囲で判定)';
}

/**
 * 再放送候補の表示行 (番組名と放送開始の日時)
 * @param replacement 候補
 * @param formatDate 日時の整形 (省略時は現在の地域設定の文字列)
 * @return 表示文字列
 */
export function seriesCollectionReplacementText(
    replacement: SeriesCollectionReplacement,
    formatDate: (value: number) => string = value => new Date(value).toLocaleString(),
): string {
    return `${replacement.name} (${formatDate(replacement.startAt)})`;
}
