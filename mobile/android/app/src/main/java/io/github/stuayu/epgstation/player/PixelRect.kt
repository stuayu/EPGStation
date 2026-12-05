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

/**
 * 映像の縦横比を保ったまま、矩形の中へ収める (中央寄せ、余白は上下か左右)。
 * SurfaceView は与えられた大きさへ映像を引き伸ばすため、全画面など矩形の比率が映像と違うときは、ここで収めた矩形を渡す。
 *
 * @param rect 映像を置ける矩形
 * @param aspect 映像の表示上の縦横比 (幅 / 高さ、画素の縦横比を含む)。0 以下・NaN・無限大のときは矩形をそのまま返す
 * @return 収めた矩形
 */
fun fitRectToAspect(rect: PixelRect, aspect: Double): PixelRect {
    if (!rect.visible || !aspect.isFinite() || aspect <= 0.0) return rect
    val rectAspect = rect.width.toDouble() / rect.height.toDouble()
    if (Math.abs(rectAspect - aspect) < 0.001) return rect
    return if (rectAspect > aspect) {
        val w = Math.round(rect.height * aspect).toInt().coerceIn(1, rect.width)
        PixelRect(rect.x + (rect.width - w) / 2, rect.y, w, rect.height)
    } else {
        val h = Math.round(rect.width / aspect).toInt().coerceIn(1, rect.height)
        PixelRect(rect.x, rect.y + (rect.height - h) / 2, rect.width, h)
    }
}
