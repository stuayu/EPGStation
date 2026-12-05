package io.github.stuayu.epgstation

import android.content.Intent
import android.os.Build
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/** Web UI からアプリ本体の画面を開くプラグイン (`client/src/platform/EpgsApp.ts` が呼ぶ)。 */
@CapacitorPlugin(name = "EpgsApp")
class EpgsAppPlugin : Plugin() {
    /** 接続先 (サーバ) の一覧画面を開く。 */
    @PluginMethod
    fun openConnectionSettings(call: PluginCall) {
        val activity = getActivity()
        if (activity == null) {
            call.reject("Activity unavailable")
            return
        }
        activity.runOnUiThread {
            activity.startActivity(
                Intent(activity, SettingsActivity::class.java)
                    .putExtra(SettingsActivity.EXTRA_OPENED_FROM_APP, true)
            )
        }
        call.resolve()
    }

    /**
     * PiP の出入りを Web UI へ送る。MainActivity の onPictureInPictureModeChanged から呼ぶ。
     *
     * @param active PiP 中か
     */
    fun emitPictureInPicture(active: Boolean) {
        notifyListeners("pip", JSObject().put("active", active))
    }

    /** アプリ内ログ (設定 > アプリのログ) 用に、ネイティブ側のログと端末情報を返す。 */
    @PluginMethod
    fun getLogs(call: PluginCall) {
        val entries = JSArray()
        AppLog.snapshot().forEach { entries.put(it) }
        val version =
            try {
                val info = context.packageManager.getPackageInfo(context.packageName, 0)
                "${info.versionName} (${info.longVersionCode})"
            } catch (_: Exception) {
                "-"
            }
        call.resolve(
            JSObject()
                .put("entries", entries)
                .put("appVersion", version)
                .put("os", "Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")
                .put("device", "${Build.MANUFACTURER} ${Build.MODEL}")
        )
    }

    /** ネイティブ側のログを消す。 */
    @PluginMethod
    fun clearLogs(call: PluginCall) {
        AppLog.clear()
        call.resolve()
    }
}
