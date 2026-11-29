/**
 * ネイティブプレイヤーの録画シークバーの計算を集めた純粋関数。
 * DOM・Vue・ネイティブプラグインに依存しないので、Node の単体テストから直接読み込める。
 * 位置・時間の単位はすべて秒、割合 (ratio) は 0〜1、描画用の位置 (left / width) は 0〜100 (%)。
 */

/** 録画の CM 区間 (秒)。`cmRanges` prop の 1 件 */
export interface NativeSeekRange {
    start: number;
    end: number;
}

/** シークバー上のチャプターマーカー 1 件 */
export interface NativeSeekChapterMark {
    key: number;
    /** 左端からの位置 (%) */
    left: number;
    title: string | null;
}

/** シークバー上の帯 1 件 (CM 区間など) */
export interface NativeSeekSegment {
    /** 左端からの位置 (%) */
    left: number;
    /** 幅 (%) */
    width: number;
}

/** 数値を lower〜upper へ収める */
function clamp(value: number, lower: number, upper: number): number {
    return Math.min(upper, Math.max(lower, value));
}

/**
 * 総時間としてシークできるか。0 / 負 / NaN / Infinity (ライブ相当・未確定) は false。
 * @param duration 総時間 (秒)
 * @return boolean シークできるなら true
 */
export function isSeekable(duration: number): boolean {
    return Number.isFinite(duration) && duration > 0;
}

/**
 * つまみの値 (input[type=range] の value) を秒の確定位置へ変換する。
 * シークできない総時間、または有限でない値は null を返し、呼び出し側は seek を送らない。
 * @param value つまみの値 (秒)
 * @param duration 総時間 (秒)
 * @return number | null 0〜duration へ収めた位置。送れない場合は null
 */
export function resolveSeekTarget(value: number, duration: number): number | null {
    if (isSeekable(duration) === false || Number.isFinite(value) === false) return null;

    return clamp(value, 0, duration);
}

/**
 * input[type=range] の max。シークできないときは 1 にして、範囲が潰れないようにする (input は disabled になる)。
 * @param duration 総時間 (秒)
 * @return number max に入れる値
 */
export function resolveSeekInputMax(duration: number): number {
    return isSeekable(duration) ? duration : 1;
}

/**
 * 操作バーに出す再生位置 (秒) を決める。
 * ドラッグ中・離した直後の確定値 (pending) があればそれを優先し、無ければ親からの再生位置を使う。
 * ネイティブ時計の更新で pending を上書きしないよう、呼び出し側が pending を保持する。
 * @param pending ドラッグ中または確定直後の位置。無ければ null
 * @param position 親が渡す再生位置 (秒)
 * @param duration 総時間 (秒)
 * @return number 表示する位置 (秒)。シークできる総時間があれば 0〜duration に収める
 */
export function resolveDisplayPosition(pending: number | null, position: number, duration: number): number {
    const source = pending !== null && Number.isFinite(pending) ? pending : Number.isFinite(position) ? position : 0;
    if (isSeekable(duration) === false) return Math.max(0, source);

    return clamp(source, 0, duration);
}

/**
 * 再生済みの割合 (0〜1)。総時間がシークできない値のときは 0。
 * @param position 再生位置 (秒)
 * @param duration 総時間 (秒)
 * @return number 0〜1
 */
export function computeProgressRatio(position: number, duration: number): number {
    if (isSeekable(duration) === false) return 0;

    return clamp(resolveDisplayPosition(null, position, duration) / duration, 0, 1);
}

/**
 * バッファ済みの割合 (0〜1)。NaN・負・総時間超えは 0〜1 へ収める。総時間がシークできないときは 0。
 * @param bufferedEnd バッファ済みの終端位置 (秒)
 * @param duration 総時間 (秒)
 * @return number 0〜1
 */
export function computeBufferedRatio(bufferedEnd: number, duration: number): number {
    if (isSeekable(duration) === false || Number.isFinite(bufferedEnd) === false) return 0;

    return clamp(bufferedEnd / duration, 0, 1);
}

/**
 * チャプターマーカーの位置を求める。
 * 総時間が無い、開始位置が有限でない、0 未満または総時間を超える場合は描かない (0 除算もしない)。
 * @param chapters チャプター一覧 (開始位置は秒)
 * @param duration 総時間 (秒)
 * @return NativeSeekChapterMark[] 描くマーカーの一覧
 */
export function computeChapterPositions(chapters: ReadonlyArray<{ id: number; startAt: number; title: string | null }>, duration: number): NativeSeekChapterMark[] {
    if (isSeekable(duration) === false) return [];

    return chapters
        .filter(chapter => Number.isFinite(chapter.startAt) && chapter.startAt >= 0 && chapter.startAt <= duration)
        .map(chapter => ({
            key: chapter.id,
            left: clamp((chapter.startAt / duration) * 100, 0, 100),
            title: chapter.title,
        }));
}

/**
 * CM 区間などの帯の位置と幅を求める。
 * 総時間の外へ出る部分は切り詰め、切り詰めた結果が空になる区間・不正な区間は描かない。
 * @param ranges 区間一覧 (秒)
 * @param duration 総時間 (秒)
 * @return NativeSeekSegment[] 描く帯の一覧
 */
export function computeRangeSegments(ranges: ReadonlyArray<NativeSeekRange>, duration: number): NativeSeekSegment[] {
    if (isSeekable(duration) === false) return [];

    const segments: NativeSeekSegment[] = [];
    for (const range of ranges) {
        if (Number.isFinite(range.start) === false || Number.isFinite(range.end) === false) continue;
        const start = clamp(range.start, 0, duration);
        const end = clamp(range.end, 0, duration);
        if (end <= start) continue;
        segments.push({
            left: clamp((start / duration) * 100, 0, 100),
            width: clamp(((end - start) / duration) * 100, 0, 100),
        });
    }

    return segments;
}
