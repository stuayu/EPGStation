import { createPlaybackSessionId, PlaybackSessionIdSource } from './PlaybackSessionIdUtil';

/**
 * 視聴画面 1 つ (論理視聴) が持つ再生セッション ID の置き場。
 *
 * 画質切替・再接続・背景音声切替をまたいで同じ ID を使うため、ID は視聴画面 (VideoContainer) が
 * 取得から破棄まで管理する。配信 URL を組み立てる側 (映像コンポーネント・ストリーム API・背景音声) は
 * ここから読むだけにする。視聴画面が無いとき (null) は URL へ何も付けず、サーバ側で採番させる。
 */

let current: string | null = null;

/**
 * 現在の論理視聴の ID を返す。無ければ作る。
 * @param source: PlaybackSessionIdSource 乱数源 (テスト用)
 * @return string
 */
export function acquirePlaybackSessionId(source?: PlaybackSessionIdSource): string {
    if (current === null) current = createPlaybackSessionId(source);

    return current;
}

/**
 * 論理視聴が変わったとき (別の番組・別の録画) に新しい ID へ取り替える。
 * @param source: PlaybackSessionIdSource 乱数源 (テスト用)
 * @return string 新しい ID
 */
export function renewPlaybackSessionId(source?: PlaybackSessionIdSource): string {
    current = createPlaybackSessionId(source);

    return current;
}

/**
 * 現在の ID を返す。視聴画面が無いときは null。
 * @return string | null
 */
export function currentPlaybackSessionId(): string | null {
    return current;
}

/**
 * 視聴画面を離れるときに ID を破棄する。
 * @param expected: string | null 破棄してよい ID。一致しないなら別の視聴画面のものなので残す
 */
export function releasePlaybackSessionId(expected: string | null = null): void {
    if (expected !== null && current !== expected) return;
    current = null;
}
