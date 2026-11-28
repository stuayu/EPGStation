import type { PlaybackFreezeKind } from '../../../src/util/PlaybackStallDetector';

/**
 * 映像が固まったときの復旧手順を決める純粋関数群。
 * 実際のシーク・画質の作り直し・通知は VideoContainer が行う。ここは「次に何をするか」だけを決める。
 */

/** 1 回の固まりから復旧を試す上限。これを超えたら自動復旧を止めて利用者へ知らせる。 */
export const PLAYBACK_FREEZE_MAX_RECOVERIES = 3;

/**
 * 直前の復旧からこの時間以内に再び固まったものを同じ一件 (エピソード) とみなす。
 * 十分な時間正常に再生できたら、次の固まりは新しい一件として数え直す。
 */
export const PLAYBACK_FREEZE_EPISODE_MS = 60_000;

/** buffered-freeze で最初に行う微小シークの量 (秒)。 */
export const PLAYBACK_FREEZE_NUDGE_SEC = 0.1;

export type PlaybackFreezeRecoveryAction = 'nudge' | 'reload' | 'give-up';

export interface PlaybackFreezeRecoveryState {
    /** 現在のエピソード内で行った復旧の回数 */
    recoveries: number;
    /** 現在のエピソードで微小シークを使い切ったか */
    nudged: boolean;
    /** 直近の復旧時刻 (ms)。未実行なら null */
    lastRecoveryAt: number | null;
}

export interface PlaybackFreezeRecoveryDecision {
    action: PlaybackFreezeRecoveryAction;
    state: PlaybackFreezeRecoveryState;
}

/**
 * 固まりの復旧を行う対象の映像種別か。
 * 録画ファイルの直接再生 (Normal) とオフライン保存の再生は、この経路 (同じ配信の作り直し) の対象外。
 * @param videoType: string VideoParam の type
 * @return boolean
 */
export const canRecoverPlaybackFreeze = (videoType: string): boolean =>
    videoType === 'LiveHLS' || videoType === 'LiveMpegTs' || videoType === 'RecordedHLS' || videoType === 'RecordedStreaming';

/**
 * 復旧の状態を初期化する。
 * @return PlaybackFreezeRecoveryState
 */
export const createPlaybackFreezeRecoveryState = (): PlaybackFreezeRecoveryState => ({
    recoveries: 0,
    nudged: false,
    lastRecoveryAt: null,
});

/**
 * 検出された固まりに対して次の復旧手順を決める。
 * - buffered-freeze: 前方バッファはあるので、まず微小シークを 1 回だけ試す。だめなら作り直す。
 * - video-frozen: 微小シークでは直らないため、最初から同一画質の作り直しを行う。
 * 上限に達したら give-up を返し、以降は呼び出し側が自動復旧を止める。
 * @param kind: PlaybackFreezeKind 検出された種類 (buffered-freeze / video-frozen)
 * @param state: PlaybackFreezeRecoveryState 直前までの状態
 * @param now: number 現在時刻 (ms)
 * @return PlaybackFreezeRecoveryDecision
 */
export const decidePlaybackFreezeRecovery = (
    kind: Extract<PlaybackFreezeKind, 'buffered-freeze' | 'video-frozen'>,
    state: PlaybackFreezeRecoveryState,
    now: number,
): PlaybackFreezeRecoveryDecision => {
    const ongoing = state.lastRecoveryAt !== null && now - state.lastRecoveryAt < PLAYBACK_FREEZE_EPISODE_MS;
    const base = ongoing ? state : createPlaybackFreezeRecoveryState();

    if (base.recoveries >= PLAYBACK_FREEZE_MAX_RECOVERIES) {
        return { action: 'give-up', state: base };
    }

    const action: PlaybackFreezeRecoveryAction = kind === 'buffered-freeze' && base.nudged === false ? 'nudge' : 'reload';
    return {
        action,
        state: {
            recoveries: base.recoveries + 1,
            nudged: base.nudged === true || action === 'nudge',
            lastRecoveryAt: now,
        },
    };
};
