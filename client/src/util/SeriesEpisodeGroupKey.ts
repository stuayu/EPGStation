import type * as apid from '../../../api';

/**
 * シリーズの話数一覧 (SeriesEpisodeList / 視聴画面の NextUpPanel の話数タブ) の展開状態を扱う純粋関数。
 *
 * 展開キーは API が返す episodeGroupKey をそのまま使う (e:<話数ID> / b:<放送回ID> / r:<録画ID>)。
 * 話数不明のグループは episodeId が null なので、episodeId の文字列や 'unknown' で代用すると、
 * 別々の話数不明グループが同じキーになり、1 つを開くと他も一緒に開いてしまう。
 */

/** 展開キーの形式 (サーバの episodeGroupKeyOf と同じ)。保存された旧形式のキー (数値・'unknown') を弾くのに使う */
const EPISODE_GROUP_KEY_PATTERN = /^[ebr]:\d+$/;

/**
 * 話数グループの一意キー。API が episodeGroupKey を返すときはそれを使う。
 * 返さない旧サーバの応答では同じ規則で作り直す: 話数確定は e:、話数不明は放送回 b:、放送回も無ければ録画 r:
 * (旧応答でも話数不明同士が同じキーにならないようにするための fallback)
 * @param episode 話数グループ
 * @return キー
 */
export function seriesEpisodeGroupKey(episode: apid.SeriesEpisodeGroup): string {
    if (typeof episode.episodeGroupKey === 'string' && episode.episodeGroupKey !== '') return episode.episodeGroupKey;
    if (episode.episodeId !== null) return `e:${episode.episodeId}`;
    const broadcastId = episode.broadcasts.find(broadcast => broadcast.broadcastId !== null)?.broadcastId;
    if (typeof broadcastId === 'number') return `b:${broadcastId}`;
    const recordedId = episode.broadcasts.flatMap(broadcast => broadcast.recordings)[0]?.recordedId;
    if (typeof recordedId === 'number') return `r:${recordedId}`;
    // 録画も放送回も持たないグループは API が返さない想定。空の応答でも例外にしない
    return 'unknown';
}

/**
 * 展開キーの集合を 1 つ切り替えた新しい配列を返す (入力は変更しない)。他のキーには影響しない
 * @param keys 現在展開中のキー
 * @param key 切り替えるグループのキー
 * @return 切り替え後のキー
 */
export function toggleEpisodeGroupKey(keys: readonly string[], key: string): string[] {
    return keys.includes(key) ? keys.filter(value => value !== key) : [...keys, key];
}

/**
 * 全て展開したときの展開キー。話数不明のグループも含め、表示中の全グループを対象にする
 * @param episodes 表示中の話数グループ
 * @return 重複を除いた展開キー
 */
export function expandAllEpisodeGroupKeys(episodes: readonly apid.SeriesEpisodeGroup[]): string[] {
    return [...new Set(episodes.map(episode => seriesEpisodeGroupKey(episode)))];
}

/**
 * sessionStorage など保存された展開状態を読み戻す。形式が合わない値 (旧形式の 'unknown' や数値、文字列以外、配列以外) は捨てる。
 * 例外は出さない (壊れた保存値では展開状態が空になるだけ)
 * @param value 保存された値 (unknown)
 * @return 有効な展開キーの配列
 */
export function sanitizeExpandedEpisodeKeys(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const keys = value.filter((item): item is string => typeof item === 'string' && EPISODE_GROUP_KEY_PATTERN.test(item));
    return [...new Set(keys)];
}
