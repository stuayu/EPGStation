package io.github.stuayu.epgstation.player

/** 端末の物理ピクセルで表した矩形。 */
data class PixelRect(val x: Int, val y: Int, val width: Int, val height: Int) {
    /** 幅と高さが両方 1 以上のときだけ表示する。 */
    val visible: Boolean
        get() = width > 0 && height > 0
}

/**
 * CSS ピクセルの矩形を端末の物理ピクセルへ変換する。負の値と NaN は 0 へ丸める。
 *
 * @param x CSS ピクセルの左端
 * @param y CSS ピクセルの上端
 * @param width CSS ピクセルの幅 (0 で非表示)
 * @param height CSS ピクセルの高さ (0 で非表示)
 * @param density 端末の画面密度 (`resources.displayMetrics.density`)
 * @return 物理ピクセルの矩形
 */
fun cssRectToPixels(
    x: Double,
    y: Double,
    width: Double,
    height: Double,
    density: Float,
): PixelRect {
    return PixelRect(
        x = toPixel(x, density),
        y = toPixel(y, density),
        width = toPixel(width, density),
        height = toPixel(height, density),
    )
}

private fun toPixel(value: Double, density: Float): Int {
    val scaled = value.coerceAtLeast(0.0) * density
    if (scaled.isNaN()) return 0
    return Math.round(scaled.coerceAtMost(Int.MAX_VALUE.toDouble())).toInt()
}
