package io.github.stuayu.epgstation.player

import android.content.Context
import android.graphics.Color
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView

/**
 * 映像を描く SurfaceView を WebView の背面へ置き、WebView 側の表示位置に合わせる。 WebView の背景は透明にする。映像は SurfaceView 側だけが描く。
 *
 * @param context SurfaceView を作るためのコンテキスト
 */
class NativePlayerSurface(context: Context) {
    /** 映像を描画する SurfaceView。ExoPlayer へ渡す。 */
    val view: SurfaceView = SurfaceView(context)

    /** 映像の縦横比が矩形と違うときの余白を黒で塗るため、SurfaceView の背面へ置く。 */
    private val backdrop: View = View(context).apply { setBackgroundColor(Color.BLACK) }

    private val density: Float = context.resources.displayMetrics.density
    private var target: WebView? = null
    private var pixels: PixelRect? = null

    /** 映像の表示上の縦横比 (幅 / 高さ)。0 のときは矩形いっぱいへ広げる。 */
    private var videoAspect: Double = 0.0

    /** WebView のレイアウトが変わったら、保持している矩形を置き直す。 */
    private val relayout =
        View.OnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> applyLayout() }

    /**
     * WebView の背面 (親の index 0) へ SurfaceView を差し込み、WebView を透過させる。 既に同じ WebView へ付いているときは何もしない。
     *
     * @param webView 上に重ねる WebView
     */
    fun attach(webView: WebView) {
        if (target === webView && view.parent != null) return
        detach()
        val parent = webView.parent as? ViewGroup ?: return
        webView.setBackgroundColor(Color.TRANSPARENT)
        parent.addView(backdrop, 0, ViewGroup.LayoutParams(0, 0))
        parent.addView(view, 1, ViewGroup.LayoutParams(0, 0))
        webView.addOnLayoutChangeListener(relayout)
        target = webView
        applyLayout()
    }

    /** 親から SurfaceView を取り除き、WebView のレイアウト監視を外す。矩形の記憶は残す。 */
    fun detach() {
        target?.removeOnLayoutChangeListener(relayout)
        (view.parent as? ViewGroup)?.removeView(view)
        (backdrop.parent as? ViewGroup)?.removeView(backdrop)
        target = null
    }

    /**
     * WebView 上の CSS ピクセルの矩形を指定する。width か height が 0 のときは非表示にする。
     *
     * @param x CSS ピクセルの左端 (WebView 基準)
     * @param y CSS ピクセルの上端 (WebView 基準)
     * @param width CSS ピクセルの幅
     * @param height CSS ピクセルの高さ
     */
    fun setCssRect(x: Double, y: Double, width: Double, height: Double) {
        pixels = cssRectToPixels(x, y, width, height, density)
        applyLayout()
    }

    /**
     * 映像の縦横比を知らせる。矩形の比率と違うときは、映像を引き伸ばさず矩形の中へ収める。
     *
     * @param aspect 幅 / 高さ (画素の縦横比を含む)。0 以下は矩形いっぱいへ広げる
     */
    fun setVideoAspect(aspect: Double) {
        videoAspect = if (aspect.isFinite() && aspect > 0.0) aspect else 0.0
        applyLayout()
    }

    /** 保持している矩形を、WebView の現在位置を基準に SurfaceView へ反映する。 */
    private fun applyLayout() {
        val p = pixels ?: return
        val webView = target ?: return
        place(backdrop, p, webView)
        place(view, fitRectToAspect(p, videoAspect), webView)
    }

    private fun place(v: View, p: PixelRect, webView: WebView) {
        val lp = v.layoutParams ?: return
        lp.width = p.width
        lp.height = p.height
        (lp as? ViewGroup.MarginLayoutParams)?.let {
            it.leftMargin = webView.left + p.x
            it.topMargin = webView.top + p.y
        }
        v.layoutParams = lp
        v.visibility = if (p.visible) View.VISIBLE else View.INVISIBLE
    }
}
