package io.github.stuayu.epgstation

import android.content.Intent
import android.os.Build
import androidx.core.content.pm.PackageInfoCompat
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

    /** 登録済みの接続先を返す (タイトルバーの切り替えに使う)。認証情報・Cookie は返さない。 読めないとき (復号に失敗など) は空にする。 */
    @PluginMethod
    fun getConnectionProfiles(call: PluginCall) {
        val result = JSObject()
        val array = JSArray()
        try {
            val list = ProfileStore(context).load()
            list.profiles.forEach { profile ->
                val sub = profile.subDirectory.trim().trim('/')
                array.put(
                    JSObject()
                        .put("id", profile.id)
                        .put("name", profile.name)
                        .put("url", profile.externalUrl + if (sub.isEmpty()) "" else "/$sub")
                        .put("selected", profile.id == list.selectedId)
                )
            }
        } catch (e: Exception) {
            AppLog.w("app", "getConnectionProfiles failed: ${e.javaClass.simpleName}")
        }
        call.resolve(result.put("profiles", array))
    }

    /**
     * 接続先を切り替えて、アプリ本体の画面を作り直す (一覧画面の「開く」と同じ動作)。
     *
     * @param call `id` (切り替える接続先の id)
     */
    @PluginMethod
    fun selectConnectionProfile(call: PluginCall) {
        val id = call.getString("id")
        val activity = getActivity()
        if (id.isNullOrEmpty() || activity == null) {
            call.reject("Invalid request")
            return
        }
        try {
            val store = ProfileStore(context)
            store.save(store.load().select(id))
        } catch (e: Exception) {
            call.reject("Profile not found")
            return
        }
        AppLog.i("app", "switch connection profile")
        activity.runOnUiThread {
            activity.startActivity(
                Intent(activity, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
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
                "${info.versionName} (${PackageInfoCompat.getLongVersionCode(info)})"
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
