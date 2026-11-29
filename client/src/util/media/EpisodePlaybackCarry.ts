/**
 * 同じ話数の別録画へ切り替えるときの再生位置の引き継ぎ (視聴画面 → NextUp のシリーズタブ など)
 *
 * 判定本体は src/util/EpisodePlaybackPositionUtil.ts (resolveEpisodePlaybackCarry)。ここは画面側の材料集めと URL 組み立て:
 * - 再生中の位置は VideoContainer が登録する provider から読む (NextUpPanel は VideoContainer の子ではないため)
 * - 放送回 (SeriesBroadcast.id) は話数一覧の broadcasts[].recordings から引く
 * - 録画開始時刻 (videoFile.startAt) と長さは録画 API の videoFiles から引く
 * - 引き継ぎは視聴画面の 2 経路 (`/recorded/watch` と `/recorded/streaming/:id`) に付ける。詳細ページ等は対象外
 */
import { resolveEpisodePlaybackCarry } from '../../../../src/util/EpisodePlaybackPositionUtil';
import type { EpisodePlaybackCarryFailure, EpisodePlaybackCarryResult } from '../../../../src/util/EpisodePlaybackPositionUtil';

/** 再生中の録画の状態 (VideoContainer が登録する) */
export interface CurrentPlaybackSnapshot {
    // 再生中の VideoFile の id。取れなければ null (startAt の補正が行えない)
    videoFileId: number | null;
    // 再生位置 (秒)
    position: number;
    // 動画全体の長さ (秒)
    duration: number;
}

let currentPlaybackProvider: (() => CurrentPlaybackSnapshot | null) | null = null;

/**
 * 再生中の録画の状態を返す関数を登録する。視聴画面を破棄するとき null で外す
 * @param provider 状態を返す関数。null で解除
 */
export function setCurrentPlaybackProvider(provider: (() => CurrentPlaybackSnapshot | null) | null): void {
    currentPlaybackProvider = provider;
}

/**
 * 再生中の録画の状態を読む。登録が無い・値が不正 (位置や長さが有限でない) なら null
 * @return CurrentPlaybackSnapshot | null
 */
export function readCurrentPlayback(): CurrentPlaybackSnapshot | null {
    if (currentPlaybackProvider === null) return null;
    const snapshot = currentPlaybackProvider();
    if (snapshot === null) return null;
    if (!Number.isFinite(snapshot.position) || !Number.isFinite(snapshot.duration) || snapshot.duration <= 0) return null;
    return snapshot;
}

/** 話数一覧の 1 録画 (引き継ぎの放送回を引くのに必要な項目だけ) */
export interface EpisodeCarryRecordingLike {
    recordedId: number;
}

/** 話数一覧の放送回 (引き継ぎの放送回を引くのに必要な項目だけ) */
export interface EpisodeCarryBroadcastLike {
    broadcastId: number | null;
    recordings: EpisodeCarryRecordingLike[];
}

/** 話数一覧の話 (引き継ぎの放送回を引くのに必要な項目だけ) */
export interface EpisodeCarryEpisodeLike {
    broadcasts: EpisodeCarryBroadcastLike[];
}

/**
 * 録画が属する放送回 (SeriesBroadcast.id) を話数一覧から引く。見つからない・放送回が不明なら null
 * @param episodes 話数一覧
 * @param recordedId 録画 ID
 * @return number | null
 */
export function findBroadcastIdOfRecording(episodes: readonly EpisodeCarryEpisodeLike[], recordedId: number): number | null {
    for (const episode of episodes) {
        for (const broadcast of episode.broadcasts) {
            if (broadcast.recordings.some(recording => recording.recordedId === recordedId)) return broadcast.broadcastId;
        }
    }
    return null;
}

/** 録画 API の videoFiles の 1 件 (引き継ぎ計算に使う項目だけ) */
export interface EpisodeCarryVideoFileLike {
    id: number;
    startAt?: number;
    duration?: number;
}

/**
 * 録画 API の videoFiles から、指定の動画の録画開始時刻 (ms) と長さ (秒) を求める。
 * 値が無いときは null (補正・終端判定をしない側に倒すため、呼び出し側は null をそのまま渡す)
 * @param videoFiles 録画 API の videoFiles
 * @param videoFileId 動画 ID
 * @return { startAt: number | null; duration: number } | null 動画が見つからなければ null
 */
export function findVideoFileTiming(
    videoFiles: readonly EpisodeCarryVideoFileLike[],
    videoFileId: number,
): { startAt: number | null; duration: number } | null {
    const file = videoFiles.find(item => item.id === videoFileId);
    if (file === undefined) return null;
    return {
        startAt: typeof file.startAt === 'number' && Number.isFinite(file.startAt) ? file.startAt : null,
        duration: typeof file.duration === 'number' && Number.isFinite(file.duration) ? file.duration : 0,
    };
}

/** 引き継げないときの表示文 (理由ごと)。別の放送回は仕様どおりの文言を使う */
export function describeEpisodeCarryFailure(reason: EpisodePlaybackCarryFailure): string {
    switch (reason) {
        case 'different-broadcast':
            return 'この録画には再生位置を引き継げません (別の放送回)';
        case 'broadcast-unknown':
            return '再生位置を引き継げません (放送回を特定できません)';
        case 'before-start':
        case 'after-end':
            return '再生位置を引き継げません (移動先に同じ場面がありません)';
        case 'no-position':
            return '再生位置を引き継げません (再生位置が 0 秒です)';
        default:
            return '再生位置を引き継げません';
    }
}

/** 遷移先の表現 (router-push に渡せる形) */
export type EpisodeCarryRouteLike = string | { path: string; query: Record<string, string> };

/**
 * 遷移先の動画 ID を求める。`/recorded/watch` は query.videoId、`/recorded/streaming/:id` は path の末尾。
 * どちらでもなければ null
 * @param location 遷移先
 * @return number | null
 */
export function resolveEpisodeCarryVideoId(location: EpisodeCarryRouteLike): number | null {
    if (typeof location === 'string') return null;
    const raw = location.path === '/recorded/watch' ? location.query.videoId : /^\/recorded\/streaming\/(\d+)$/.exec(location.path)?.[1];
    const id = Number(raw);
    return raw !== undefined && Number.isInteger(id) && id > 0 ? id : null;
}

/**
 * 遷移先へ再生位置 (?position=) を付ける。引き継ぎに対応するのは `/recorded/watch` と `/recorded/streaming/:id` だけ。
 * それ以外 (文字列の遷移先など) は null を返す
 * @param location 元の遷移先
 * @param position 引き継ぐ再生位置 (秒、整数)
 * @return EpisodeCarryRouteLike | null
 */
export function buildEpisodeCarryRoute(location: EpisodeCarryRouteLike, position: number): EpisodeCarryRouteLike | null {
    if (typeof location === 'string') return null;
    if (location.path !== '/recorded/watch' && !/^\/recorded\/streaming\/\d+$/.test(location.path)) return null;
    if (!Number.isFinite(position) || position < 0) return null;
    return { path: location.path, query: { ...location.query, position: String(Math.floor(position)) } };
}

/** resolveEpisodePlaybackCarry の入力 (画面側で集めた材料) */
export interface EpisodeCarryMaterial {
    from: { broadcastId: number | null; startAt: number | null; position: number };
    to: { broadcastId: number | null; startAt: number | null; duration: number };
}

/**
 * 材料から引き継ぎ可否と移動先の位置を求める。判定本体は resolveEpisodePlaybackCarry
 * @param material 材料
 * @return EpisodePlaybackCarryResult
 */
export function resolveEpisodeCarry(material: EpisodeCarryMaterial): EpisodePlaybackCarryResult {
    return resolveEpisodePlaybackCarry({ from: material.from, to: material.to });
}
