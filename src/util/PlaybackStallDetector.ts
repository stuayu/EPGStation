/**
 * ブラウザーから採取した再生停滞の観測値。
 * `at` は単調な経過時間ではなく、同じ時計で比較できるミリ秒値。
 */
export interface PlaybackStallSample {
    at: number;
    currentTime: number;
    bufferedEnd: number | null;
    playing: boolean;
    event: 'waiting' | 'timeupdate' | 'poll';
}

export interface PlaybackStallDecision {
    shouldFallback: boolean;
    reason: 'repeated-waiting' | 'no-progress' | null;
}

export interface PlaybackStallDetectorOptions {
    windowMs?: number;
    waitingCount?: number;
    noProgressMs?: number;
    progressEpsilonSec?: number;
    lowBufferSec?: number;
}

/**
 * Resource Timing API から得た配信データの取得実績。
 */
export interface PlaybackThroughputSample {
    at: number;
    bytes: number;
    durationMs: number;
}

/**
 * 実効帯域から選んだ fallback の結果。
 */
export interface PlaybackThroughputDecision {
    profileId: string | null;
    bandwidthKbps: number | null;
}

/**
 * 自動画質 fallback を実行してよい状態か返す。
 * 明示画質 (autoPlayback=false) は、停滞が検出されてもユーザー選択を上書きしない。
 * @param autoPlayback: boolean おまかせ選択中か
 * @param isNormalVideo: boolean ファイル直接再生か
 * @return boolean
 */
export const canAutoFallback = (autoPlayback: boolean, isNormalVideo: boolean): boolean =>
    autoPlayback === true && isNormalVideo === false;

export interface ThroughputProfile {
    id: string;
    videoBitrate?: number;
}

/**
 * 現在の映像 bitrate を、観測した帯域で安全に維持できるか判定する。
 * 停滞中でも帯域が十分なら、回線ではなく配信側のエンコード遅延を疑う材料になる。
 * @param currentId: string 現在のプリセット識別子
 * @param profiles: ThroughputProfile[] プリセットと映像 bitrate
 * @param samples: PlaybackThroughputSample[] 取得実績
 * @param now: number 判定時刻 (ms)
 * @param safetyFactor: number 帯域に対する安全率
 * @return boolean
 */
export const isPlaybackThroughputSufficient = (
    currentId: string,
    profiles: readonly ThroughputProfile[],
    samples: readonly PlaybackThroughputSample[],
    now: number,
    safetyFactor = 0.75,
): boolean => {
    if (safetyFactor <= 0 || safetyFactor > 1) return false;

    const bandwidthKbps = estimatePlaybackBandwidthKbps(samples, now);
    const currentBitrate = profiles.find(profile => profile.id === currentId)?.videoBitrate;

    return (
        bandwidthKbps !== null && typeof currentBitrate === 'number' && bandwidthKbps * safetyFactor >= currentBitrate
    );
};

const DEFAULT_OPTIONS: Required<PlaybackStallDetectorOptions> = {
    // 30 秒は、ライブの通常のパート境界待ちを単発の回線揺らぎと分離する観測窓。
    windowMs: 30_000,
    // 直近30秒で3回 waiting なら、回線不足の候補とする。
    waitingCount: 3,
    // 5秒間 currentTime がほぼ進まない状態は、バッファ枯渇の実測根拠とする。
    noProgressMs: 5_000,
    progressEpsilonSec: 0.25,
    // waiting 時、または停滞中に残っているバッファが1秒以下なら回線不足とみなす。
    lowBufferSec: 1,
};

/**
 * 再生観測列から、現在の画質では回線が不足しているかを判定する。
 * シーク・画質切替・タブ復帰の抑制は呼び出し側で行い、この関数は時計と観測値だけを扱う。
 * @param samples: PlaybackStallSample[] 観測列
 * @param now: number 判定時刻 (ms)
 * @param options: PlaybackStallDetectorOptions 判定閾値
 * @return PlaybackStallDecision
 */
export const detectPlaybackStall = (
    samples: readonly PlaybackStallSample[],
    now: number,
    options: PlaybackStallDetectorOptions = {},
): PlaybackStallDecision => {
    const config = { ...DEFAULT_OPTIONS, ...options };
    const recent = samples
        .filter(sample => Number.isFinite(sample.at) && sample.at >= now - config.windowMs && sample.at <= now)
        .sort((a, b) => a.at - b.at);
    if (recent.length === 0) {
        return { shouldFallback: false, reason: null };
    }

    const latest = recent[recent.length - 1];
    const waitingSamples = recent.filter(sample => sample.event === 'waiting' && sample.playing === true);
    const hasLowBuffer = (sample: PlaybackStallSample): boolean =>
        sample.bufferedEnd === null || sample.bufferedEnd - sample.currentTime <= config.lowBufferSec;
    if (waitingSamples.length >= config.waitingCount && hasLowBuffer(latest)) {
        return { shouldFallback: true, reason: 'repeated-waiting' };
    }

    for (const start of recent) {
        if (
            latest.at - start.at >= config.noProgressMs &&
            Math.abs(latest.currentTime - start.currentTime) <= config.progressEpsilonSec &&
            latest.playing === true &&
            hasLowBuffer(latest)
        ) {
            return { shouldFallback: true, reason: 'no-progress' };
        }
    }

    return { shouldFallback: false, reason: null };
};

/**
 * Resource Timing の直近サンプルから実効帯域を中央値で推定する。
 * 外れ値 1 件で fallback 先が飛ばないようにし、複数サンプルが揃わない場合は null を返す。
 * @param samples: PlaybackThroughputSample[] 取得実績
 * @param now: number 判定時刻 (ms)
 * @param windowMs: number 観測窓 (ms)
 * @return number | null kbps
 */
export const estimatePlaybackBandwidthKbps = (
    samples: readonly PlaybackThroughputSample[],
    now: number,
    windowMs = 30_000,
): number | null => {
    const rates = samples
        .filter(
            sample =>
                Number.isFinite(sample.at) &&
                sample.at >= now - windowMs &&
                sample.at <= now &&
                Number.isFinite(sample.bytes) &&
                sample.bytes > 0 &&
                Number.isFinite(sample.durationMs) &&
                sample.durationMs >= 100,
        )
        .map(sample => (sample.bytes * 8) / sample.durationMs)
        .sort((a, b) => a - b);
    if (rates.length < 2) return null;

    const middle = Math.floor(rates.length / 2);
    const rateMbps = rates.length % 2 === 0 ? (rates[middle - 1] + rates[middle]) / 2 : rates[middle];

    return rateMbps;
};

/**
 * 実効帯域に収まる fallback 候補を一度に選ぶ。
 * bitrate が未提供の候補は安全側の直接選択に使わず、呼び出し側の1段降格へ戻す。
 * @param currentId: string 現在のプリセット識別子
 * @param fallbackChain: string[] 低負荷順の fallback 候補
 * @param profiles: ThroughputProfile[] プリセットと映像 bitrate
 * @param samples: PlaybackThroughputSample[] 取得実績
 * @param now: number 判定時刻 (ms)
 * @param safetyFactor: number 帯域に対する bitrate の安全率
 * @return PlaybackThroughputDecision
 */
export const selectThroughputFallback = (
    currentId: string,
    fallbackChain: readonly string[],
    profiles: readonly ThroughputProfile[],
    samples: readonly PlaybackThroughputSample[],
    now: number,
    safetyFactor = 0.75,
): PlaybackThroughputDecision => {
    const bandwidthKbps = estimatePlaybackBandwidthKbps(samples, now);
    if (bandwidthKbps === null || safetyFactor <= 0 || safetyFactor > 1) {
        return { profileId: null, bandwidthKbps };
    }

    const current = profiles.find(profile => profile.id === currentId);
    const currentBitrate = current?.videoBitrate;
    const candidates = fallbackChain
        .map(id => profiles.find(profile => profile.id === id))
        .filter(
            (profile): profile is ThroughputProfile =>
                profile !== undefined && typeof profile.videoBitrate === 'number',
        );
    if (candidates.length === 0 || typeof currentBitrate !== 'number') {
        return { profileId: null, bandwidthKbps };
    }

    const maxBitrate = bandwidthKbps * safetyFactor;
    const lower = candidates.filter(profile => (profile.videoBitrate as number) < currentBitrate);
    if (lower.length === 0) return { profileId: null, bandwidthKbps };

    // 収まる中で最も高い画質を選ぶ。1つも収まらない場合は最低 bitrate へ直接落とす。
    const selected =
        [...lower]
            .filter(profile => (profile.videoBitrate as number) <= maxBitrate)
            .sort((a, b) => (b.videoBitrate as number) - (a.videoBitrate as number))[0] ??
        [...lower].sort((a, b) => (a.videoBitrate as number) - (b.videoBitrate as number))[0];

    return { profileId: selected?.id ?? null, bandwidthKbps };
};

/**
 * 停止の種類。`none` は正常・判定材料不足・一時停止/シーク/非表示などの除外条件に当たった場合。
 * - buffer-underrun: 前方バッファが枯渇して止まっている (従来の判定)
 * - buffered-freeze: 前方バッファは十分にあるのに currentTime が進まない
 * - video-frozen: 音声相当の currentTime は進むのに、表示フレーム数が増えない (映像トラックがある場合だけ)
 */
export type PlaybackFreezeKind = 'buffer-underrun' | 'buffered-freeze' | 'video-frozen' | 'none';

/**
 * 停止の種類と、その根拠になった規則名。
 * buffer-underrun のときは従来の reason (repeated-waiting / no-progress) を返す。
 */
export interface PlaybackFreezeDecision {
    kind: PlaybackFreezeKind;
    reason: 'repeated-waiting' | 'no-progress' | 'buffered-freeze' | 'video-frozen' | null;
}

/**
 * 停止分類へ渡す video 要素の観測値。
 * `bufferedAhead` は `bufferedEnd - currentTime` (秒)。取得できないときは null。
 * `totalVideoFrames` (getVideoPlaybackQuality) と `presentedFrames` (requestVideoFrameCallback) は、
 * 取得できないブラウザでは null のままにする。両方 null のときは video-frozen を判定しない。
 * `hasVideoTrack` は videoWidth / videoHeight > 0 から求める (音声のみ再生を映像停止と誤認しないため)。
 */
export interface PlaybackFreezeSample {
    at: number;
    currentTime: number;
    bufferedAhead: number | null;
    paused: boolean;
    seeking: boolean;
    readyState: number;
    hidden: boolean;
    hasVideoTrack: boolean;
    totalVideoFrames: number | null;
    presentedFrames: number | null;
    event?: PlaybackStallSample['event'];
}

/** 現在位置を含む連続バッファの残り秒数。取得失敗時は null。 */
export const getPlaybackBufferedAhead = (
    ranges: Pick<TimeRanges, 'length' | 'start' | 'end'>,
    currentTime: number,
): number | null => {
    try {
        for (let i = 0; i < ranges.length; i++) {
            const start = ranges.start(i);
            const end = ranges.end(i);
            if (start <= currentTime && currentTime <= end) return Math.max(0, end - currentTime);
        }
        return 0;
    } catch {
        return null;
    }
};

/** timeupdate を間引きつつ 30 秒の履歴と waiting/poll を保持する。 */
export const appendPlaybackFreezeSample = (
    samples: readonly PlaybackFreezeSample[],
    sample: PlaybackFreezeSample,
): PlaybackFreezeSample[] => {
    const recent = samples.filter(item => item.at >= sample.at - 30_000 && item.at <= sample.at);
    if (sample.event === 'timeupdate') {
        const previous = [...recent].reverse().find(item => item.event === 'timeupdate');
        if (previous !== undefined && sample.at - previous.at < 250) return recent;
    }
    return [...recent, sample];
};

export interface PlaybackFreezeOptions extends PlaybackStallDetectorOptions {
    freezeWindowMs?: number;
    freezeCoverageToleranceMs?: number;
    freezeMinAheadSec?: number;
    videoFrozenMinAdvanceRatio?: number;
}

const DEFAULT_FREEZE_OPTIONS: Required<
    Pick<
        PlaybackFreezeOptions,
        'freezeWindowMs' | 'freezeCoverageToleranceMs' | 'freezeMinAheadSec' | 'videoFrozenMinAdvanceRatio'
    >
> = {
    // 5 秒は通常の decoder 待ち (数百 ms) と分けつつ、利用者が固まったと感じる前に検知する窓 (1 秒周期の poll 4〜5 回分)。
    freezeWindowMs: 5_000,
    // 窓の先頭と末尾がそれぞれ窓の端から 1 秒以内に観測されていること。poll 1 回分の揺らぎだけを許す。
    freezeCoverageToleranceMs: 1_000,
    // 前方バッファが 1.5 秒以上あるのに currentTime が進まないなら、バッファ枯渇ではなく再生の詰まりとみなす。
    // 1 秒以下は buffer-underrun 側へ回す (1.0〜1.5 秒は判定しない)。
    freezeMinAheadSec: 1.5,
    // video-frozen は、窓の中で currentTime が窓の長さの半分以上進んでいるときだけ判定する。
    videoFrozenMinAdvanceRatio: 0.5,
};

/**
 * 直近の観測窓で、一つの計数器 (フレーム数) が動いたか確認する。
 * 2 点未満しか取れない場合は判定材料が無いので unknown を返す。
 * @param values: (number | null)[] 窓内のフレーム数
 * @return 'flat' | 'moving' | 'unknown'
 */
const classifyFrameCounter = (values: readonly (number | null)[]): 'flat' | 'moving' | 'unknown' => {
    const numbers = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
    if (numbers.length < 2) return 'unknown';

    return Math.max(...numbers) === Math.min(...numbers) ? 'flat' : 'moving';
};

/**
 * 映像・音声の観測列から、停止の種類を分類する。
 * 判定に必要な観測が揃わないとき、および正常な一時停止・シーク・非表示のときは `none` を返す。
 * 時計と観測値だけを扱い、回復の実行 (微小シーク・画質の作り直し) は呼び出し側が行う。
 * @param samples: PlaybackFreezeSample[] 観測列 (時刻は同じ時計で比較できること)
 * @param now: number 判定時刻 (ms)
 * @param options: PlaybackFreezeOptions 判定閾値
 * @return PlaybackFreezeDecision
 */
export const classifyPlaybackFreeze = (
    samples: readonly PlaybackFreezeSample[],
    now: number,
    options: PlaybackFreezeOptions = {},
): PlaybackFreezeDecision => {
    const none: PlaybackFreezeDecision = { kind: 'none', reason: null };
    const config = { ...DEFAULT_OPTIONS, ...DEFAULT_FREEZE_OPTIONS, ...options };
    const observed = samples
        .filter(sample => Number.isFinite(sample.at) && sample.at <= now)
        .sort((a, b) => a.at - b.at);

    // 1. 前方バッファ枯渇。従来の判定 (detectPlaybackStall) をそのまま使う。シーク中・非表示中の観測は捨てる。
    const underrun = detectPlaybackStall(
        observed
            .filter(sample => sample.seeking === false && sample.hidden === false)
            .map(sample => ({
                at: sample.at,
                currentTime: sample.currentTime,
                bufferedEnd: sample.bufferedAhead === null ? null : sample.currentTime + sample.bufferedAhead,
                playing: sample.paused === false,
                event: sample.event ?? 'poll',
            })),
        now,
        options,
    );
    if (underrun.shouldFallback === true) {
        return { kind: 'buffer-underrun', reason: underrun.reason };
    }

    // 2・3. 再生の詰まり。観測窓の全点が「再生中・シーク無し・表示中・データあり」であることを要求する。
    const windowStart = now - config.freezeWindowMs;
    const recent = observed.filter(sample => sample.at >= windowStart);
    if (recent.length < 2) return none;
    const first = recent[0];
    const latest = recent[recent.length - 1];
    if (
        first.at - windowStart > config.freezeCoverageToleranceMs ||
        now - latest.at > config.freezeCoverageToleranceMs
    ) {
        return none;
    }
    const eligible = recent.every(
        sample =>
            sample.paused === false && sample.seeking === false && sample.hidden === false && sample.readyState >= 2,
    );
    if (eligible === false) return none;

    const currentTimes = recent.map(sample => sample.currentTime);
    const progressRange = Math.max(...currentTimes) - Math.min(...currentTimes);
    if (progressRange <= config.progressEpsilonSec) {
        // 2. 前方バッファがあるのに進まない (バッファ枯渇は上で判定済み)
        const hasEnoughBuffer = recent.every(
            sample => sample.bufferedAhead !== null && sample.bufferedAhead >= config.freezeMinAheadSec,
        );
        return hasEnoughBuffer === true ? { kind: 'buffered-freeze', reason: 'buffered-freeze' } : none;
    }

    // 3. 映像だけ止まる: currentTime は進んでいるのに、取得できた表示フレーム数が増えない。
    // 映像トラックが無い (音声のみ) 場合と、フレーム数を取得できない場合は判定しない。
    const hasVideoTrack = recent.every(sample => sample.hasVideoTrack === true);
    if (hasVideoTrack === false) return none;
    const advance = latest.currentTime - first.currentTime;
    if (advance < (config.freezeWindowMs / 1000) * config.videoFrozenMinAdvanceRatio) return none;
    // 表示フレーム数 (rVFC) と復号フレーム数 (getVideoPlaybackQuality) のどちらかが止まり、動いている計数器が無いことを要求する。
    // 表示だけ止まり復号が進む状態は、画面外・バックグラウンド描画の停止と区別できないため判定しない。
    const presented = classifyFrameCounter(recent.map(sample => sample.presentedFrames));
    const decoded = classifyFrameCounter(recent.map(sample => sample.totalVideoFrames));
    if (presented === 'moving' || decoded === 'moving') return none;
    if (presented === 'flat' || decoded === 'flat') {
        // 停止した 5 秒の直前にも同じ長さの窓を設け、同じ計数器が平均 5 fps 超で進んだことを確認する。
        // 静止画コンテンツや観測開始直後のフレーム数停止を、故障と誤認しない。
        const previous = observed.filter(
            sample => sample.at >= windowStart - config.freezeWindowMs && sample.at <= windowStart,
        );
        if (
            previous.length < 2 ||
            previous[0].at - (windowStart - config.freezeWindowMs) > config.freezeCoverageToleranceMs ||
            windowStart - previous[previous.length - 1].at > config.freezeCoverageToleranceMs ||
            previous.some(
                sample =>
                    sample.paused || sample.seeking || sample.hidden || sample.readyState < 2 || !sample.hasVideoTrack,
            )
        )
            return none;
        const wasMoving = (key: 'presentedFrames' | 'totalVideoFrames'): boolean => {
            const values = previous.filter(sample => sample[key] !== null && Number.isFinite(sample[key]));
            if (values.length < 2) return false;
            const start = values[0];
            const end = values[values.length - 1];
            if (
                start.at - (windowStart - config.freezeWindowMs) > config.freezeCoverageToleranceMs ||
                windowStart - end.at > config.freezeCoverageToleranceMs
            )
                return false;
            const elapsed = (end.at - start.at) / 1000;
            return (
                elapsed > 0 &&
                ((end[key] as number) - (start[key] as number)) / elapsed > 5 &&
                values.every(
                    (value, index) => index === 0 || (value[key] as number) >= (values[index - 1][key] as number),
                )
            );
        };
        if (
            !(presented === 'flat' && wasMoving('presentedFrames')) &&
            !(decoded === 'flat' && wasMoving('totalVideoFrames'))
        )
            return none;
        return { kind: 'video-frozen', reason: 'video-frozen' };
    }

    return none;
};
