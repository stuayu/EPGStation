/**
 * 同じ話数の別録画へ切り替えたときに再生位置を引き継げるかの判定。
 *
 * 引き継ぎは「同じ放送回 (SeriesBroadcast.id) の別ファイル」に限る。TS とエンコード済み動画のように
 * 同じ放送の別ファイルなら、番組の時刻軸は揃っている。別局・再放送では CM の位置・編集・開始時刻が違うため
 * 秒数をそのままコピーすると別の場面へ飛ぶ。
 *
 * 同一放送でも録画開始時刻 (VideoFile.startAt) がずれる場合がある (TS の先頭の取りこぼし、
 * エンコード時のトリム) ため、両方の startAt があるときは「番組時刻」の差で補正する。
 */

export const EPISODE_PLAYBACK_POSITION_UNAVAILABLE_MESSAGE = '再生位置を引き継げません';

export type EpisodePlaybackCarryFailure =
    // どちらかの放送回が不明 (放送予定から特定できていない録画)
    | 'broadcast-unknown'
    // 別の放送回 (別局・再放送)
    | 'different-broadcast'
    // 引き継ぐ再生位置が無い (0 秒)
    | 'no-position'
    // 補正後の位置が移動先の録画開始より前 (移動先に映っていない部分)
    | 'before-start'
    // 補正後の位置が移動先の録画終了以降
    | 'after-end';

export interface EpisodePlaybackSide {
    // SeriesBroadcast.id (放送回)。特定できていなければ null
    broadcastId: number | null;
    // VideoFile.startAt (ms)。取得できていなければ null
    startAt: number | null;
}

export interface EpisodePlaybackCarryInput {
    from: EpisodePlaybackSide & { position: number };
    to: EpisodePlaybackSide & { duration: number };
}

export type EpisodePlaybackCarryResult =
    | {
          carried: true;
          // 移動先で開始する位置 (秒、整数)
          position: number;
          // 録画開始時刻の差で補正したか。startAt が取れない側があれば false (元の秒数をそのまま使う)
          corrected: boolean;
      }
    | {
          carried: false;
          reason: EpisodePlaybackCarryFailure;
          message: typeof EPISODE_PLAYBACK_POSITION_UNAVAILABLE_MESSAGE;
      };

/**
 * 話数の別録画への再生位置の引き継ぎ可否と移動先の位置を求める純粋関数
 * @param input: EpisodePlaybackCarryInput 移動元の再生位置と移動先の録画情報
 * @return EpisodePlaybackCarryResult
 */
export function resolveEpisodePlaybackCarry(input: EpisodePlaybackCarryInput): EpisodePlaybackCarryResult {
    const fail = (reason: EpisodePlaybackCarryFailure): EpisodePlaybackCarryResult => ({
        carried: false,
        reason,
        message: EPISODE_PLAYBACK_POSITION_UNAVAILABLE_MESSAGE,
    });

    const { from, to } = input;
    if (from.broadcastId === null || to.broadcastId === null) return fail('broadcast-unknown');
    if (from.broadcastId !== to.broadcastId) return fail('different-broadcast');
    if (!Number.isFinite(from.position) || from.position <= 0) return fail('no-position');

    let position: number;
    let corrected: boolean;
    if (from.startAt !== null && to.startAt !== null) {
        // 移動元の番組時刻 = 移動元の録画開始 + 再生位置。移動先の録画内の位置へ直す
        const programMs = from.startAt + from.position * 1000;
        position = Math.round((programMs - to.startAt) / 1000);
        corrected = true;
    } else {
        position = Math.round(from.position);
        corrected = false;
    }

    if (position < 0) return fail('before-start');
    if (to.duration > 0 && position >= to.duration) return fail('after-end');

    return { carried: true, position, corrected };
}
