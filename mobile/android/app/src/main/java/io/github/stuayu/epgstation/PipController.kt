package io.github.stuayu.epgstation

import android.app.Activity
import android.app.PictureInPictureParams
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import android.util.Rational
import androidx.annotation.RequiresApi

/** ピクチャーインピクチャー (PiP) の判定を行う純粋関数の集まり。JVM テストの対象。 */
object PipPolicy {
    /** PiP の API (setPictureInPictureParams / enterPictureInPictureMode の params 版) が使える最小 SDK。 */
    const val MIN_SDK = 26

    /** setAutoEnterEnabled が使える最小 SDK。 */
    const val AUTO_ENTER_MIN_SDK = 31

    /**
     * ホームへ戻る操作で PiP に入るかどうかを返す。
     *
     * @param sdkInt 端末の SDK バージョン
     * @param pipSupported 端末が PiP 機能を持つか
     * @param hasPlaybackContext 視聴中か (バックグラウンド音声の再生 context が登録されているか)
     * @param pipPreferred 設定 「PiP を優先する」
     * @return PiP に入るなら true
     */
    fun shouldEnterPictureInPicture(
        sdkInt: Int,
        pipSupported: Boolean,
        hasPlaybackContext: Boolean,
        pipPreferred: Boolean,
    ): Boolean {
        return sdkInt >= MIN_SDK && pipSupported && hasPlaybackContext && pipPreferred
    }

    /**
     * 画面から離れたとき (onStop) にバックグラウンド音声へ切り替えるかどうかを返す。
     *
     * PiP 中は映像を維持するため切り替えない。PiP 中に onStop が来たのは PiP が閉じられたときなので、その場合だけ切り替える。
     *
     * @param isInPictureInPictureMode 現在 PiP 表示中か
     * @return 音声専用へ切り替えるなら true
     */
    fun shouldSwitchToAudioOnStop(isInPictureInPictureMode: Boolean): Boolean {
        return !isInPictureInPictureMode
    }

    /**
     * 画面から離れたときに PiP へ自動で入るかどうかを返す (API 31 以降の setAutoEnterEnabled 用)。
     *
     * @param sdkInt 端末の SDK バージョン
     * @param pipSupported 端末が PiP 機能を持つか
     * @param hasPlaybackContext 視聴中か
     * @param pipPreferred 設定 「PiP を優先する」
     * @return 自動で入るなら true
     */
    fun shouldAutoEnter(
        sdkInt: Int,
        pipSupported: Boolean,
        hasPlaybackContext: Boolean,
        pipPreferred: Boolean,
    ): Boolean {
        return sdkInt >= AUTO_ENTER_MIN_SDK &&
            shouldEnterPictureInPicture(sdkInt, pipSupported, hasPlaybackContext, pipPreferred)
    }
}

/** PiP の入退場とパラメータ更新を担当する。Activity を渡して呼ぶ。 */
object PipController {
    /** 設定 「PiP を優先する」の保存先 (background_audio の SharedPreferences)。 */
    private const val PREFS_NAME = "background_audio"
    private const val KEY_PIP_PREFERRED = "pip_preferred"

    /** 映像の比率。 */
    private const val ASPECT_NUMERATOR = 16
    private const val ASPECT_DENOMINATOR = 9

    /**
     * 「PiP を優先する」の設定値を返す。未保存のときは既定の ON。
     *
     * @param context 任意の Context
     * @return 設定値
     */
    fun isPipPreferred(context: Context): Boolean {
        return context
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getBoolean(KEY_PIP_PREFERRED, true)
    }

    /**
     * 「PiP を優先する」の設定値を保存する。
     *
     * @param context 任意の Context
     * @param value 設定値
     */
    fun savePipPreferred(context: Context, value: Boolean) {
        context
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(KEY_PIP_PREFERRED, value)
            .apply()
    }

    /**
     * 端末が PiP に対応しているかを返す。
     *
     * @param activity 対象の Activity
     * @return 対応していれば true
     */
    fun isSupported(activity: Activity): Boolean {
        return activity.packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)
    }

    /** 操作バーから PiP へ切り替える。自動開始設定はそのまま使う。 */
    fun enterManually(activity: Activity): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || !isSupported(activity)) return false
        return activity.enterPictureInPictureMode(buildParams(autoEnter = isPipPreferred(activity)))
    }

    /**
     * 視聴中かつ設定が ON なら PiP へ入る。ホームへ戻る操作 (onUserLeaveHint) から呼ぶ。
     *
     * @param activity 対象の Activity
     */
    fun enterIfPreferred(activity: Activity) {
        val enter =
            PipPolicy.shouldEnterPictureInPicture(
                sdkInt = Build.VERSION.SDK_INT,
                pipSupported = isSupported(activity),
                hasPlaybackContext = BackgroundAudio.context != null,
                pipPreferred = isPipPreferred(activity),
            )
        if (!enter || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        try {
            activity.enterPictureInPictureMode(buildParams(autoEnter = true))
        } catch (e: IllegalStateException) {
            // PiP に入れない端末状態では従来どおり onStop で音声専用へ切り替える
            Log.w("EPGS", "Picture-in-picture is unavailable: ${e.javaClass.simpleName}")
        }
    }

    /**
     * 視聴状態・設定の変化を PiP のパラメータへ反映する。API 31 以降は自動 PiP の可否も更新する。
     *
     * @param activity 対象の Activity
     */
    fun refresh(activity: Activity) {
        // プラグインメソッドは Capacitor の作業スレッドから呼ばれるため UI スレッドで PiP の API を触る
        activity.runOnUiThread { applyParams(activity) }
    }

    private fun applyParams(activity: Activity) {
        if (Build.VERSION.SDK_INT < PipPolicy.MIN_SDK) return
        if (!isSupported(activity)) return
        val autoEnter =
            PipPolicy.shouldAutoEnter(
                sdkInt = Build.VERSION.SDK_INT,
                pipSupported = true,
                hasPlaybackContext = BackgroundAudio.context != null,
                pipPreferred = isPipPreferred(activity),
            )
        try {
            activity.setPictureInPictureParams(buildParams(autoEnter))
        } catch (e: IllegalArgumentException) {
            Log.w("EPGS", "Picture-in-picture params are rejected: ${e.javaClass.simpleName}")
        }
    }

    /**
     * PiP のパラメータを組み立てる。SDK 26 以上でだけ呼ぶ。
     *
     * @param autoEnter 画面から離れたときに自動で PiP へ入るか (API 31 未満では無視される)
     * @return PiP のパラメータ
     */
    @RequiresApi(Build.VERSION_CODES.O)
    private fun buildParams(autoEnter: Boolean): PictureInPictureParams {
        val builder =
            PictureInPictureParams.Builder()
                .setAspectRatio(Rational(ASPECT_NUMERATOR, ASPECT_DENOMINATOR))
        if (Build.VERSION.SDK_INT >= PipPolicy.AUTO_ENTER_MIN_SDK) {
            builder.setAutoEnterEnabled(autoEnter)
        }
        return builder.build()
    }
}
