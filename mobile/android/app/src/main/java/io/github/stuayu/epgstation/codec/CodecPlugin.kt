package io.github.stuayu.epgstation.codec

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONArray
import org.json.JSONObject

/** 端末のデコーダ能力を WebView へ返す Capacitor プラグイン。 */
@CapacitorPlugin(name = "EpgsCodecs")
class CodecPlugin : Plugin() {
    /**
     * 対象 MIME のデコーダ能力を `{ decoders: [...] }` で返す。 取得できない値は null で返し、推定値には estimated = true を付ける。
     *
     * @param call Capacitor の呼び出し
     */
    @PluginMethod
    fun getVideoDecoders(call: PluginCall) {
        try {
            val decoders = JSONArray()
            for (capability in queryDecoders()) {
                decoders.put(toJson(capability))
            }
            call.resolve(JSObject().put("decoders", decoders))
        } catch (e: Exception) {
            call.reject("Failed to read codec capabilities: ${e.javaClass.simpleName}")
        }
    }

    /** 能力情報を JSON 化する。null は JSONObject.NULL で明示する (put(null) はキーを消すため)。 */
    private fun toJson(capability: DecoderCapability): JSONObject {
        val profileLevels = JSONArray()
        for (pl in capability.profileLevels) {
            profileLevels.put(JSONObject().put("profile", pl.profile).put("level", pl.level))
        }
        return JSONObject()
            .put("mime", capability.mime)
            .put("name", capability.name)
            .put("hardwareAccelerated", capability.hardwareAccelerated ?: JSONObject.NULL)
            .put("softwareOnly", capability.softwareOnly ?: JSONObject.NULL)
            .put("estimated", capability.estimated)
            .put("maxWidth", capability.maxWidth ?: JSONObject.NULL)
            .put("maxHeight", capability.maxHeight ?: JSONObject.NULL)
            .put("maxFps", capability.maxFps ?: JSONObject.NULL)
            .put("profileLevels", profileLevels)
    }
}
