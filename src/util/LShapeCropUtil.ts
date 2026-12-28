/**
 * L 字放送の切り取り (D5)。
 *
 * L 字放送は画面の左・下などに情報帯が出るため、その帯を切り落として映像だけを拡大する。
 * 字幕・コメントの層は拡大せず、映像の要素だけに CSS transform を当てる。
 * ここは計算だけを持つ純粋関数の集まりで、DOM への適用は client 側 (BaseVideo) が行う。
 */

/** 情報帯のある向き。L 字の二辺 (例: 左と下) を切り落とす */
export type LShapeCropDirection = 'left-bottom' | 'left-top' | 'right-bottom' | 'right-top';

/** 切り取る割合 (各辺ごと、映像の幅または高さに対する比率) の選択肢 */
export const L_SHAPE_CROP_RATIOS: readonly number[] = [0.05, 0.1, 0.15, 0.2, 0.25];

/** 切り取る向きの選択肢 */
export const L_SHAPE_CROP_DIRECTIONS: readonly LShapeCropDirection[] = [
    'left-bottom',
    'left-top',
    'right-bottom',
    'right-top',
];

/** 既定の切り取り割合 */
export const DEFAULT_L_SHAPE_CROP_RATIO = 0.1;

/** 既定の切り取り向き */
export const DEFAULT_L_SHAPE_CROP_DIRECTION: LShapeCropDirection = 'left-bottom';

/** 向きの表示名 */
export const L_SHAPE_CROP_DIRECTION_LABELS: Record<LShapeCropDirection, string> = {
    'left-bottom': '左と下',
    'left-top': '左と上',
    'right-bottom': '右と下',
    'right-top': '右と上',
};

/** 切り取り量。各辺の切り落とし量 (映像要素の幅・高さに対する比率) */
export interface LShapeCropTrim {
    left: number;
    right: number;
    top: number;
    bottom: number;
}

/**
 * 映像要素に当てる変換。
 * `transform: translate(offsetX, offsetY) scale(scale) translate(-trimLeft, -trimTop)` を
 * `transform-origin: 0 0` で適用すると、残した領域が要素の中央に収まる。
 * 量は要素自身の幅・高さに対する比率 (CSS の % と同じ単位)。
 */
export interface LShapeCropGeometry {
    scale: number;
    offsetX: number;
    offsetY: number;
    trimLeft: number;
    trimTop: number;
}

/** 切り取り設定 (利用者の選択) */
export interface LShapeCropSetting {
    enabled: boolean;
    ratio: number;
    direction: LShapeCropDirection;
}

/**
 * 向きと割合から各辺の切り落とし量を求める。
 * 情報帯のある二辺だけに割合を当て、残り二辺は 0 にする。
 * @param ratio 切り取る割合 (0 より大きく 0.5 未満)
 * @param direction 切り取る向き
 * @return LShapeCropTrim
 */
export const computeLShapeCropTrim = (ratio: number, direction: LShapeCropDirection): LShapeCropTrim => {
    const left = direction.startsWith('left') ? ratio : 0;
    const right = direction.startsWith('right') ? ratio : 0;
    const top = direction.endsWith('top') ? ratio : 0;
    const bottom = direction.endsWith('bottom') ? ratio : 0;
    return { left, right, top, bottom };
};

/**
 * 切り取り後の領域を要素の中に収める拡大率と位置を求める (縦横比は保つ)。
 * 残す領域の幅と高さの両方が要素に収まるよう、拡大率は大きい方の辺に合わせる。
 * 切り取る割合が 0 以下、または 0.5 以上 (残りが無い) のときは null を返す。
 * @param ratio 切り取る割合
 * @param direction 切り取る向き
 * @return LShapeCropGeometry | null
 */
export const computeLShapeCropGeometry = (ratio: number, direction: LShapeCropDirection): LShapeCropGeometry | null => {
    if (Number.isFinite(ratio) === false || ratio <= 0 || ratio >= 0.5) return null;
    const trim = computeLShapeCropTrim(ratio, direction);
    const keepWidth = 1 - trim.left - trim.right;
    const keepHeight = 1 - trim.top - trim.bottom;
    const scale = Math.min(1 / keepWidth, 1 / keepHeight);
    // 残した領域を要素の中央へ置く (拡大後の領域の左上の位置)
    const offsetX = (1 - scale * keepWidth) / 2;
    const offsetY = (1 - scale * keepHeight) / 2;
    return { scale, offsetX, offsetY, trimLeft: trim.left, trimTop: trim.top };
};

/**
 * 幾何から CSS の transform 文字列を作る。
 * @param geometry computeLShapeCropGeometry の結果
 * @return transform 文字列
 */
export const buildLShapeCropTransform = (geometry: LShapeCropGeometry): string => {
    const percent = (value: number): string => `${Number((value * 100).toFixed(4))}%`;
    return (
        `translate(${percent(geometry.offsetX)}, ${percent(geometry.offsetY)}) ` +
        `scale(${Number(geometry.scale.toFixed(6))}) ` +
        `translate(${percent(-geometry.trimLeft)}, ${percent(-geometry.trimTop)})`
    );
};

/** 保存値が切り取り割合の選択肢か */
export const isLShapeCropRatio = (value: unknown): value is number =>
    typeof value === 'number' && L_SHAPE_CROP_RATIOS.includes(value);

/** 保存値が切り取り向きの選択肢か */
export const isLShapeCropDirection = (value: unknown): value is LShapeCropDirection =>
    typeof value === 'string' && (L_SHAPE_CROP_DIRECTIONS as readonly string[]).includes(value);

/** 割合の選択肢を次へ送る (最後の次は最初へ戻る)。選択肢に無い値は既定から送る */
export const nextLShapeCropRatio = (current: number): number => {
    const index = L_SHAPE_CROP_RATIOS.indexOf(current);
    const base = index < 0 ? L_SHAPE_CROP_RATIOS.indexOf(DEFAULT_L_SHAPE_CROP_RATIO) : index;
    return L_SHAPE_CROP_RATIOS[(base + 1) % L_SHAPE_CROP_RATIOS.length];
};

/** 向きの選択肢を次へ送る (最後の次は最初へ戻る)。選択肢に無い値は既定から送る */
export const nextLShapeCropDirection = (current: LShapeCropDirection): LShapeCropDirection => {
    const index = L_SHAPE_CROP_DIRECTIONS.indexOf(current);
    const base = index < 0 ? L_SHAPE_CROP_DIRECTIONS.indexOf(DEFAULT_L_SHAPE_CROP_DIRECTION) : index;
    return L_SHAPE_CROP_DIRECTIONS[(base + 1) % L_SHAPE_CROP_DIRECTIONS.length];
};

/**
 * 映像要素へ当てるスタイルを求める。無効、または切り取りが計算できないときは null (何も当てない)。
 * @param setting 利用者の切り取り設定
 * @return transform の文字列、または null
 */
export const resolveLShapeCropTransform = (setting: LShapeCropSetting): string | null => {
    if (setting.enabled !== true) return null;
    const geometry = computeLShapeCropGeometry(setting.ratio, setting.direction);
    return geometry === null ? null : buildLShapeCropTransform(geometry);
};
