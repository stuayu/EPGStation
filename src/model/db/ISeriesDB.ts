import type { QueryRunner } from 'typeorm';
import Recorded from '../../db/entities/Recorded';
import WatchHistory from '../../db/entities/WatchHistory';
import RecordedSeriesLink, { SeriesAirType } from '../../db/entities/RecordedSeriesLink';
import Series from '../../db/entities/Series';
import SeriesAlias from '../../db/entities/SeriesAlias';
import SeriesChangeHistory, { SeriesChangeAction } from '../../db/entities/SeriesChangeHistory';
import SeriesEpisode from '../../db/entities/SeriesEpisode';
import SeriesPendingMatch from '../../db/entities/SeriesPendingMatch';
import SeriesReservationHint from '../../db/entities/SeriesReservationHint';
export interface NewSeries {
    title: string;
    // 表示名の出所 ('dictionary': 作品辞書の正式タイトル / 'manual': 手動設定)
    titleSource?: string | null;
    normalizedTitle: string;
    preferredChannelId: number | null;
    // 作品辞書で確定した場合の しょぼいカレンダー TID
    syobocalTid?: number | null;
    // 作品辞書で確定した場合の Annict 作品 ID
    annictId?: string | null;
    // 全ジャンル番組辞書 (Wikidata) で確定した場合の項目 ID
    wikidataQid?: string | null;
    // Wikidata 経由で判明した TMDb テレビシリーズ ID
    tmdbId?: number | null;
    // 読み仮名 (あいうえお順の並べ替え用)
    titleKana?: string | null;
    // 放送クール
    seasonYear?: number | null;
    seasonName?: string | null;
    // 放送予定総話数
    totalEpisodes?: number | null;
    createdAt: number;
    updatedAt: number;
}
export interface NewEpisode {
    seriesId: number;
    seasonNumber: number;
    episodeNumber: number | null;
    episodeLabel: string | null;
    // 作品辞書 (しょぼいカレンダー) から引けたサブタイトル。引けなければ null
    title: string | null;
    // 旧: 話数へ直接コメントを書いていた名残。新規作成では書かない (放送回コメントは SeriesBroadcast へ保存する)
    comment?: string | null;
    // 旧: コメントの出所 ('dictionary' | 'manual')
    commentSource?: string | null;
    airedAt: number | null;
    createdAt: number;
    updatedAt: number;
}
export interface SaveSeriesLink {
    recordedId: number;
    seriesId: number;
    channelId: number;
    episodeId: number | null;
    // 録画が指す放送回 (SeriesBroadcast.id)。放送回が無い割当では null (既存の値は残さない)
    broadcastId: number | null;
    airType: RecordedSeriesLink['airType'];
    matchMethod: RecordedSeriesLink['matchMethod'];
    confidence: number;
    manualLock: boolean;
    createdAt: number;
    updatedAt: number;
}
// 初回放送 1 件 (新番組の検出用)
export interface FirstBroadcastRow {
    seriesId: number;
    seriesTitle: string;
    channelId: number;
    startAt: number;
    airType: string;
}

export interface SeriesRecordedRow {
    recordedId: number;
    channelId: number;
    channelName: string | null;
    recordedTitle: string;
    startAt: number;
    endAt: number;
    episodeId: number | null;
    seasonNumber: number | null;
    episodeNumber: number | null;
    episodeLabel: string | null;
    // 話数共通のサブタイトル (作品辞書由来)。表示には broadcastSubTitle を優先する
    episodeTitle: string | null;
    // 当該放送回のサブタイトル (放送予定由来)。放送回が無い録画は null
    broadcastSubTitle: string | null;
    // 話数共通コメント (旧データ。新規の録画は放送回コメントを使う)
    episodeComment: string | null;
    // 話数共通コメントの出所 ('dictionary' | 'manual')
    episodeCommentSource: string | null;
    // 録画が指す放送回 (SeriesBroadcast.id)。放送回が無い録画は null
    broadcastId: number | null;
    // その放送回のコメント (ProgComment。手動確定の値があればそれ)。放送回が無い録画は null
    broadcastComment: string | null;
    airType: string;
    confidence: number;
}
/**
 * 録画 1 件に紐づくシリーズ・エピソードの表示用情報 (一覧のタイトル表示に使う)
 * episodeTitle には放送回のサブタイトルを優先した表示値を入れる (SeriesEpisodeTitle.resolveEpisodeDisplayTitle)
 */
export interface RecordedSeriesInfo {
    seriesId: number;
    seriesTitle: string;
    seasonNumber: number | null;
    episodeNumber: number | null;
    episodeLabel: string | null;
    episodeTitle: string | null;
    episodeComment: string | null;
    episodeCommentSource: string | null;
    airType: string;
}

export type SeriesSortKey = 'updatedAt' | 'title' | 'firstAiredAt' | 'lastAiredAt' | 'recordedCount' | 'totalFileSize';
export type SeriesStatusFilter = 'onair' | 'finished';
// シリーズの出所。'dictionary': 作品辞書 (しょぼいカレンダー / Annict / Wikidata) 由来の外部 ID を持つ / 'local': 録画タイトルから作られた
export type SeriesOriginFilter = 'dictionary' | 'local';

export interface SeriesListQuery {
    keyword?: string;
    offset: number;
    limit: number;
    sort: SeriesSortKey;
    order: 'asc' | 'desc';
    seasonYear?: number;
    seasonName?: string;
    // 'onair': 直近に録画があり完結していない / 'finished': 総話数に到達済み、または一定期間録画が無い
    status?: SeriesStatusFilter;
    // 'dictionary': 外部辞書起点のシリーズのみ / 'local': 録画タイトルから作られたシリーズのみ
    origin?: SeriesOriginFilter;
    // 放送中とみなす最終録画からの経過時間 (ms)。status の判定に使う
    onairWithinMs: number;
}

export interface SeriesListRow {
    series: Series;
    recordedCount: number;
    totalFileSize: number;
    firstAiredAt: number | null;
    lastAiredAt: number | null;
    unwatchedCount: number;
}

/**
 * シリーズ 1 件分の集計値 (SeriesListRow から Series 本体を除いたもの)
 */
export type SeriesSummaryRow = Omit<SeriesListRow, 'series'>;

/**
 * 保存済みの放送回 1 件 (今期番組のカレンダーの曜日・時刻・局の判定に使う最小限の項目)
 */
export interface SeriesBroadcastRow {
    seriesId: number;
    channelId: number;
    startAt: number;
    airType: string;
}

export interface SeriesSeasonRow {
    seasonYear: number;
    seasonName: string;
    count: number;
}

/**
 * 録画が紐づいていないシリーズ 1 件 (削除候補)
 */
export interface EmptySeriesRow {
    series: Series;
    // このシリーズを指しているエイリアス辞書の件数 (シリーズと一緒に消える)
    aliasCount: number;
    // このシリーズに登録されているエピソード数 (シリーズと一緒に消える)
    episodeCount: number;
}

export interface SeriesChannelRow {
    channelId: number;
    channelName: string | null;
    count: number;
}
export interface PendingCandidate {
    seriesId: number;
    seriesTitle: string;
    score: number;
}
export type PendingMatchReason = 'ambiguous' | 'source-unavailable';
export interface NewPendingMatch {
    recordedId: number;
    normalizedTitle: string;
    channelId: number;
    candidates: PendingCandidate[];
    reason?: PendingMatchReason;
    createdAt: number;
}
export interface NewHistory {
    recordedId: number;
    action: SeriesChangeAction;
    previous: RecordedSeriesLink | null;
    createdAt: number;
}
export interface NewReservationHint {
    reserveId: number;
    seriesId: number;
    episodeId: number;
    airType: SeriesAirType;
    createdAt: number;
}
export default interface ISeriesDB {
    findCandidates(normalizedTitle: string): Promise<Series[]>;
    /**
     * 引き当てキー (normalizedTitle) が完全一致するシリーズを引く。
     * キーを別の値へ寄せる前に、既存シリーズと衝突しないかを確かめるために使う
     * @param normalizedTitle: string
     * @param excludeSeriesId: number | undefined 除外するシリーズ id (自分自身)
     * @return Promise<Series[]>
     */
    findByNormalizedTitleExact(normalizedTitle: string, excludeSeriesId?: number): Promise<Series[]>;
    /**
     * しょぼいカレンダーの TID からシリーズを引く (作品辞書で確定した録画を同一シリーズへ寄せるために使う)
     * @param syobocalTid: number
     * @return Promise<Series | null>
     */
    findBySyobocalTid(syobocalTid: number): Promise<Series | null>;
    /**
     * Annict 作品 ID からシリーズを引く (しょぼいカレンダー未収録の作品を同一シリーズへ寄せるために使う)
     * @param annictId: string
     * @return Promise<Series | null>
     */
    findByAnnictId(annictId: string): Promise<Series | null>;
    /**
     * Wikidata 項目 ID からシリーズを引く (アニメ辞書に無い番組を同一シリーズへ寄せるために使う)
     * @param wikidataQid: string
     * @return Promise<Series | null>
     */
    findByWikidataQid(wikidataQid: string): Promise<Series | null>;
    createSeries(value: NewSeries): Promise<Series>;
    findEpisode(seriesId: number, seasonNumber: number, episodeNumber: number | null): Promise<SeriesEpisode | null>;
    findEpisodeById(id: number): Promise<SeriesEpisode | null>;
    /**
     * 録画 ID の一覧に対応するシリーズ・エピソード情報をまとめて引く (一覧表示で N+1 にしない)
     * @param recordedIds: number[]
     * @return Promise<Map<number, RecordedSeriesInfo>> シリーズに紐づいていない録画はキーごと含まれない
     */
    findSeriesInfoByRecordedIds(recordedIds: number[]): Promise<Map<number, RecordedSeriesInfo>>;
    createEpisode(value: NewEpisode): Promise<SeriesEpisode>;
    /**
     * エピソードのサブタイトル・放送回コメントを作品辞書の値で補完する。
     * 手動編集で入った値を消さないよう、現在 null の項目にのみ書き込む
     * @param episodeId: number
     * @param value: 補完する項目 (省略した項目は触らない)
     * @param updatedAt: number
     * @return Promise<void>
     */
    fillEpisodeMetadata(
        episodeId: number,
        value: { title?: string | null; titleSyobocalKey?: string; comment?: string | null },
        updatedAt: number,
    ): Promise<void>;
    /**
     * エピソードの放送回コメントを手動で設定する (null で削除)。
     * 手動設定した値は以後の自動補完で上書きされない
     * @param episodeId: number
     * @param comment: string | null
     * @param updatedAt: number
     * @return Promise<boolean> 対象のエピソードが無ければ false
     */
    updateEpisodeComment(episodeId: number, comment: string | null, updatedAt: number): Promise<boolean>;
    /**
     * シリーズの作品コメントを設定する
     * @param seriesId: number
     * @param comment: string | null
     * @param source: 'dictionary' | 'manual' 出所 ('manual' は自動補完で上書きされない)
     * @param updatedAt: number
     * @return Promise<boolean> 対象のシリーズが無ければ false
     */
    updateSeriesComment(
        seriesId: number,
        comment: string | null,
        source: 'dictionary' | 'manual',
        updatedAt: number,
    ): Promise<boolean>;
    findLink(recordedId: number): Promise<RecordedSeriesLink | null>;
    saveLink(value: SaveSeriesLink): Promise<RecordedSeriesLink>;
    list(keyword: string | undefined, offset: number, limit: number): Promise<[Series[], number]>;
    /**
     * 並べ替え・絞り込み付きでシリーズ一覧を取得する。
     * 録画件数・容量・初回/最終放送日時・未視聴数は 1 クエリで集計する (一覧で N+1 にしない)
     * @param option: SeriesListQuery
     * @return Promise<[SeriesListRow[], number]> 行と総件数
     */
    query(option: SeriesListQuery): Promise<[SeriesListRow[], number]>;
    /**
     * シリーズ 1 件分の集計値 (録画件数・容量・初回/最終放送日時・未視聴数) を返す。
     * 一覧の query() と同じ集計をシリーズ詳細でも使うためのもの
     * @param seriesId: number
     * @return Promise<SeriesSummaryRow | null> シリーズが無い場合は null
     */
    querySummary(seriesId: number): Promise<SeriesSummaryRow | null>;
    /**
     * 正規化タイトルが指定の接頭辞で始まるシリーズを返す (マージ候補の前方一致検索用)
     * @param prefix: string 正規化済みの接頭辞。空文字の場合は空配列を返す
     * @param limit: number 最大件数
     * @param excludeSeriesId?: number 除外するシリーズ ID (マージ元自身)
     * @return Promise<Series[]>
     */
    findByNormalizedTitlePrefix(prefix: string, limit: number, excludeSeriesId?: number): Promise<Series[]>;
    /**
     * 一覧に出ているシリーズ群の録画行をまとめて取得する (欠番・重複判定用)
     * @param seriesIds: number[]
     * @return Promise<Map<number, SeriesRecordedRow[]>>
     */
    listRecordedForSeriesIds(seriesIds: number[]): Promise<Map<number, SeriesRecordedRow[]>>;
    /**
     * 登録されているクールの一覧を新しい順で返す (絞り込み UI の選択肢用)
     * @return Promise<SeriesSeasonRow[]>
     */
    listSeasons(): Promise<SeriesSeasonRow[]>;
    /**
     * 指定のクールに属するシリーズを返す (今期番組のカレンダー用)
     * @return Promise<Series[]>
     */
    listSeriesInSeason(seasonYear: number, seasonName: string): Promise<Series[]>;
    /** 放送開始が [from, to) の初回放送 (airType = 'first') をシリーズの表示名つきで返す (C5)。外部へは問い合わせない */
    listFirstBroadcastsInRange(from: number, to: number): Promise<FirstBroadcastRow[]>;
    /**
     * シリーズ ID の一覧に対応する保存済みの放送回を返す (今期番組のカレンダーで曜日・時刻・局を決める用)
     * @return Promise<SeriesBroadcastRow[]>
     */
    listBroadcastsForSeriesIds(seriesIds: number[]): Promise<SeriesBroadcastRow[]>;
    /**
     * シリーズごとの最古の録画開始日時を 1 クエリでまとめて引く (クール推測用)
     * @return Promise<Map<number, number>> シリーズ ID → 最古の startAt
     */
    findFirstAiredAtMap(): Promise<Map<number, number>>;
    getSeries(id: number): Promise<Series | null>;
    listRecorded(seriesId: number, channelId?: number): Promise<SeriesRecordedRow[]>;
    listChannels(seriesId: number): Promise<SeriesChannelRow[]>;
    /** 録画、動画、サムネイル、ドロップログと視聴履歴を一括取得する */
    findEpisodeRecordingDetails(ids: number[]): Promise<{ recorded: Recorded[]; histories: WatchHistory[] }>;
    /**
     * 複数シリーズについて、代表となる録画サムネイルの相対パスを 1 クエリでまとめて引く
     * (一覧表示でシリーズごとに問い合わせると N+1 になるため)
     * @param seriesIds: number[]
     * @return Promise<Map<number, string>> シリーズ ID → thumbnail.filePath
     */
    findThumbnailPaths(seriesIds: number[]): Promise<Map<number, string>>;
    deleteLink(recordedId: number): Promise<void>;
    countOtherLinksByEpisode(episodeId: number, recordedId: number): Promise<number>;
    updateExternalMetadata(
        id: number,
        value: {
            title?: string;
            titleSource?: string | null;
            // 自動判定の引き当てキー。作品辞書で作品が確定しているシリーズだけ、辞書の正式タイトル由来のキーへ寄せる
            normalizedTitle?: string;
            annictId?: string | null;
            syobocalTid?: number | null;
            wikidataQid?: string | null;
            tmdbId?: number | null;
            titleKana?: string | null;
            seasonYear?: number | null;
            seasonName?: string | null;
            seasonSource?: string | null;
            totalEpisodes?: number | null;
        },
    ): Promise<void>;

    // --- 未確定キュー (S9 §4.5) ---
    upsertPendingMatch(value: NewPendingMatch): Promise<SeriesPendingMatch>;
    /**
     * candidatesJson (SeriesPendingMatch のカラム) をパースする。
     * 壊れた JSON が入っていても一覧表示全体を落とさないよう空配列を返し、パース失敗はログへ出す
     * @param json: string
     * @param context?: string ログに出す識別情報 (呼び出し元で分かる場合のみ、例: recordedId=1)
     * @return PendingCandidate[]
     */
    parsePendingCandidates(json: string, context?: string): PendingCandidate[];
    listPendingMatches(offset: number, limit: number): Promise<[SeriesPendingMatch[], number]>;
    getPendingMatch(id: number): Promise<SeriesPendingMatch | null>;
    findPendingMatchByRecordedId(recordedId: number): Promise<SeriesPendingMatch | null>;
    deletePendingMatchByRecordedId(recordedId: number): Promise<void>;
    deletePendingMatch(id: number): Promise<void>;

    // --- エイリアス辞書 (S11 §4.8) ---
    findAlias(normalizedTitle: string): Promise<SeriesAlias | null>;
    /**
     * エイリアス辞書へ「正規化タイトル → シリーズ」の対応を記録する
     * @param normalizedTitle: string
     * @param seriesId: number
     * @param createdAt: number
     * @param source: string 学習元 ('manual': 手動修正 / 'llm': LLM 抽出 + 検証済み)
     * @return Promise<SeriesAlias>
     */
    upsertAlias(normalizedTitle: string, seriesId: number, createdAt: number, source?: string): Promise<SeriesAlias>;
    listAlias(seriesId?: number): Promise<SeriesAlias[]>;
    /**
     * ID を指定してエイリアス 1 件を取得する
     * @param id: number
     * @return Promise<SeriesAlias | null>
     */
    getAlias(id: number): Promise<SeriesAlias | null>;
    /**
     * エイリアスの付け替え先シリーズと学習元を更新する (正規化タイトルは変えない)
     * @param id: number
     * @param seriesId: number 付け替え先
     * @param source: string 学習元 ('manual' / 'llm')
     * @return Promise<SeriesAlias>
     */
    updateAlias(id: number, seriesId: number, source: string): Promise<SeriesAlias>;
    deleteAlias(id: number): Promise<void>;

    // --- 変更履歴 / Undo (S11 §4.8) ---
    addHistory(value: NewHistory): Promise<SeriesChangeHistory>;
    getHistory(id: number): Promise<SeriesChangeHistory | null>;
    getLatestHistoryForRecorded(recordedId: number): Promise<SeriesChangeHistory | null>;
    markHistoryUndone(id: number): Promise<void>;

    // --- マージ / 分割 (S11 §4.8) ---
    /**
     * fromSeriesId のリンク・エピソード・エイリアスを toSeriesId へ付け替え、fromSeriesId を削除する
     * @return 移動したリンク数
     */
    mergeSeries(fromSeriesId: number, toSeriesId: number): Promise<number>;
    /**
     * recordedIds のリンクを新しいシリーズへ分割する (episodeId は分割後クリアされる)
     * @return 作成された新シリーズ
     */
    splitSeries(sourceSeriesId: number, recordedIds: number[], newTitle: string): Promise<Series>;

    // --- 空シリーズの掃除 ---
    /**
     * 録画が 1 件も紐づいていないシリーズを列挙する。
     * マージ・分割・録画削除の結果取り残された自動生成シリーズを掛けるために使う
     * @return Promise<EmptySeriesRow[]> 更新日時の新しい順
     */
    listEmptySeries(): Promise<EmptySeriesRow[]>;
    /**
     * シリーズをエピソード・エイリアス辞書・予約ヒントごと削除する。
     * 録画が紐づいているシリーズは誤削除を防ぐためスキップする
     * @param ids: number[] 削除対象のシリーズ ID
     * @return Promise<number> 実際に削除したシリーズ数
     */
    deleteSeriesByIds(ids: number[]): Promise<number>;

    // --- バックアップ / リストア (DBTools 用) ---
    findAllSeries(): Promise<Series[]>;
    findAllEpisodes(): Promise<SeriesEpisode[]>;
    findAllLinks(): Promise<RecordedSeriesLink[]>;
    findAllAliases(): Promise<SeriesAlias[]>;
    findAllPendingMatches(): Promise<SeriesPendingMatch[]>;
    findAllHistories(): Promise<SeriesChangeHistory[]>;
    restoreSeries(items: Series[], queryRunner?: QueryRunner): Promise<void>;
    restoreEpisodes(items: SeriesEpisode[], queryRunner?: QueryRunner): Promise<void>;
    restoreLinks(items: RecordedSeriesLink[], queryRunner?: QueryRunner): Promise<void>;
    restoreAliases(items: SeriesAlias[], queryRunner?: QueryRunner): Promise<void>;
    restorePendingMatches(items: SeriesPendingMatch[], queryRunner?: QueryRunner): Promise<void>;
    restoreHistories(items: SeriesChangeHistory[], queryRunner?: QueryRunner): Promise<void>;

    // --- 補完予約提案の airType ヒント (§4.7) ---
    /**
     * 欠番補完予約提案から予約を作成した際に、録画完了時点で使う airType のヒントを保存する
     */
    saveReservationHint(value: NewReservationHint): Promise<SeriesReservationHint>;
    findReservationHintByReserveId(reserveId: number): Promise<SeriesReservationHint | null>;
    deleteReservationHint(id: number): Promise<void>;

    // --- 放送回コメントの修復 (旧データの移し替え。SeriesCommentRepairModel から使う) ---
    /**
     * 録画が 1 件以上紐付いている作品 ID を昇順で返す (一括修復の対象)
     * @return Promise<number[]>
     */
    listSeriesIdsWithLinks(): Promise<number[]>;
    /**
     * 作品に紐付く録画の放送局・放送開始時刻・現在の放送回を返す (判定の材料)
     * @param seriesId: number
     * @return Promise<CommentRepairLinkRow[]> recordedId の昇順
     */
    listLinksForCommentRepair(seriesId: number): Promise<CommentRepairLinkRow[]>;
    /**
     * 作品の話数を全件返す
     * @param seriesId: number
     * @return Promise<SeriesEpisode[]>
     */
    listEpisodesBySeriesId(seriesId: number): Promise<SeriesEpisode[]>;
    /**
     * 録画が指す放送回を設定する (null で解除)。放送回の内容は変えない
     * @param recordedId: number
     * @param broadcastId: number | null
     * @return Promise<void>
     */
    updateLinkBroadcastId(recordedId: number, broadcastId: number | null): Promise<void>;
    /**
     * 話数コメントを空にする。期待するコメントのままで、手動編集 (commentSource: 'manual') されていない場合だけ更新する
     * (判定から適用までの間にユーザーが書き換えた値を消さないため)
     * @param episodeId: number
     * @param expectedComment: string 判定時の話数コメント
     * @param updatedAt: number
     * @return Promise<boolean> 更新したら true
     */
    clearEpisodeCommentIfUnchanged(episodeId: number, expectedComment: string, updatedAt: number): Promise<boolean>;
    /**
     * 話数コメントを元へ戻す。空のままで、手動編集されていない場合だけ戻す (ロールバック用)
     * @param episodeId: number
     * @param value: { comment, commentSource } 戻す値
     * @param updatedAt: number
     * @return Promise<boolean> 戻したら true
     */
    restoreEpisodeComment(
        episodeId: number,
        value: { comment: string; commentSource: string | null },
        updatedAt: number,
    ): Promise<boolean>;
    /**
     * 放送回を指している録画の件数 (放送回を削除してよいかの判定に使う)
     * @param broadcastId: number
     * @return Promise<number>
     */
    countLinksByBroadcastId(broadcastId: number): Promise<number>;
}

// 放送回の紐付け修復で録画 1 件に必要な項目
export interface CommentRepairLinkRow {
    recordedId: number;
    episodeId: number | null;
    channelId: number;
    startAt: number;
    broadcastId: number | null;
}
