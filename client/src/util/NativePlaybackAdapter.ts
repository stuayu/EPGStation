/**
 * ネイティブプレイヤー (NativeVideo) を BaseVideo 互換の最小操作として扱うアダプタ。
 * DPlayer が無い映像で、キーボードショートカット・次の話への位置引き継ぎを動かすために使う。
 * ネイティブ側の値は不正な数値を返し得るため、ここで有限・非負へ正規化する。
 */

/** NativeVideo の public メソッドのうち操作に使うもの */
export interface NativePlaybackSource {
    togglePlay(): void;
    seekBy(deltaSec: number): void;
    seekTo(positionSec: number): void;
    getPosition(): number;
    getDuration(): number;
}

/** キーボード・次の話への引き継ぎが使う最小の操作面 (BaseVideo の同名メソッドと同じ意味) */
export interface PlaybackControlAdapter {
    togglePlay(): void;
    seekBy(deltaSec: number): void;
    setCurrentTime(positionSec: number): void;
    getCurrentTime(): number;
    getDuration(): number;
}

/**
 * 有限かつ 0 以上の値に直す。NaN・Infinity・負数は 0 にする。
 * @param value 元の値
 * @return 正規化した秒数
 */
export const normalizeNativeSeconds = (value: unknown): number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;

/**
 * NativeVideo の操作メソッドから BaseVideo 互換のアダプタを作る。
 * メソッドが欠けている (旧版のネイティブ映像) ときは、呼ばれても何もしない側へ倒す。
 * @param source NativeVideo の参照。映像が無ければ null
 * @return PlaybackControlAdapter | null
 */
export const createNativePlaybackAdapter = (source: Partial<NativePlaybackSource> | null | undefined): PlaybackControlAdapter | null => {
    if (source === null || typeof source !== 'object') return null;
    return {
        togglePlay: (): void => {
            if (typeof source.togglePlay === 'function') source.togglePlay();
        },
        seekBy: (deltaSec: number): void => {
            if (typeof source.seekBy === 'function' && Number.isFinite(deltaSec)) source.seekBy(deltaSec);
        },
        setCurrentTime: (positionSec: number): void => {
            if (typeof source.seekTo === 'function' && Number.isFinite(positionSec)) source.seekTo(Math.max(0, positionSec));
        },
        getCurrentTime: (): number => (typeof source.getPosition === 'function' ? normalizeNativeSeconds(source.getPosition()) : 0),
        getDuration: (): number => (typeof source.getDuration === 'function' ? normalizeNativeSeconds(source.getDuration()) : 0),
    };
};
