package io.github.stuayu.epgstation.share

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import androidx.core.content.FileProvider
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import java.io.IOException
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Web UI から画像を端末へ保存・共有するプラグイン (`client/src/platform/EpgsShare.ts` が呼ぶ)。
 *
 * 画像は data URL で受け取り、検証・デコード・書き込みはすべてバックグラウンドスレッドで行う。 結果の resolve / reject はメインスレッドへ戻して返す。
 */
@CapacitorPlugin(
    name = "EpgsShare",
    permissions =
        [Permission(strings = [Manifest.permission.WRITE_EXTERNAL_STORAGE], alias = "storage")],
)
class EpgsSharePlugin : Plugin() {
    /** 保存・共有の処理を 1 本ずつ直列に行うワーカー (同時の一時ファイル掃除と書き込みを避ける)。 */
    private val worker: ExecutorService = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())

    /**
     * 画像を `Pictures/EPGStation` へ保存する。
     *
     * @param call `dataUrl` (image/jpeg か image/png の data URL)、`fileName` (任意)
     */
    @PluginMethod
    fun saveImage(call: PluginCall) {
        if (
            Build.VERSION.SDK_INT < Build.VERSION_CODES.Q &&
                getPermissionState(STORAGE_ALIAS) != PermissionState.GRANTED
        ) {
            requestPermissionForAlias(STORAGE_ALIAS, call, "saveImagePermissionCallback")
            return
        }
        runSave(call)
    }

    /**
     * 画像を共有画面 (ACTION_SEND) で開く。一時ファイルを FileProvider 経由で渡す。
     *
     * @param call `dataUrl`、`fileName` (任意)、`text` (任意の添えテキスト)
     */
    @PluginMethod
    fun shareImage(call: PluginCall) {
        val activity = getActivity()
        if (activity == null) {
            call.reject("Activity unavailable", ShareErrorCode.SHARE_FAILED.wire)
            return
        }
        val dataUrl = call.getString("dataUrl")
        val fileName = call.getString("fileName")
        val text = call.getString("text")
        val appContext = context.applicationContext
        worker.execute {
            try {
                val (ok, bytes) = prepareImage(dataUrl)
                val dir = ShareImageFiles.shareDir(appContext)
                ShareImageFiles.cleanExpired(dir, System.currentTimeMillis())
                val file =
                    ShareImageFiles.write(
                        dir,
                        ShareFileName.sanitize(fileName, ok.extension),
                        bytes,
                    )
                val uri =
                    FileProvider.getUriForFile(
                        appContext,
                        "${appContext.packageName}.fileprovider",
                        file,
                    )
                mainHandler.post { openShareSheet(call, activity, uri, text) }
            } catch (e: ShareException) {
                rejectOnMain(call, e.code)
            } catch (e: IOException) {
                rejectOnMain(call, ShareErrorCode.SHARE_FAILED)
            } catch (e: IllegalArgumentException) {
                // FileProvider が共有範囲外のパスを拒否した場合
                rejectOnMain(call, ShareErrorCode.SHARE_FAILED)
            }
        }
    }

    /** 権限のダイアログ後に呼ばれる。許可されたときだけ保存を続ける。 */
    @PermissionCallback
    private fun saveImagePermissionCallback(call: PluginCall) {
        if (getPermissionState(STORAGE_ALIAS) != PermissionState.GRANTED) {
            call.reject(
                ShareErrorCode.PERMISSION_DENIED.message,
                ShareErrorCode.PERMISSION_DENIED.wire,
            )
            return
        }
        runSave(call)
    }

    /** 保存処理をワーカーで行い、結果をメインスレッドで返す。 */
    private fun runSave(call: PluginCall) {
        val dataUrl = call.getString("dataUrl")
        val fileName = call.getString("fileName")
        val appContext = context.applicationContext
        worker.execute {
            try {
                val (ok, bytes) = prepareImage(dataUrl)
                val uri =
                    ShareMediaStore.saveImage(
                        appContext,
                        ShareFileName.sanitize(fileName, ok.extension),
                        ok.mimeType,
                        bytes,
                    )
                mainHandler.post { call.resolve(JSObject().put("uri", uri.toString())) }
            } catch (e: ShareException) {
                rejectOnMain(call, e.code)
            } catch (e: SecurityException) {
                rejectOnMain(call, ShareErrorCode.PERMISSION_DENIED)
            } catch (e: IOException) {
                rejectOnMain(call, ShareErrorCode.SAVE_FAILED)
            }
        }
    }

    /**
     * data URL を検証してデコードし、宣言された形式のシグネチャを確かめる。ワーカーで呼ぶ。
     *
     * @throws ShareException 形式・サイズ・内容が不正なとき
     */
    private fun prepareImage(dataUrl: String?): Pair<ShareDataUrlResult.Ok, ByteArray> {
        val ok =
            when (val result = ShareDataUrl.parse(dataUrl)) {
                is ShareDataUrlResult.Error -> throw ShareException(result.code)
                is ShareDataUrlResult.Ok -> result
            }
        val bytes =
            try {
                Base64.decode(ok.base64Payload, Base64.DEFAULT)
            } catch (e: IllegalArgumentException) {
                throw ShareException(ShareErrorCode.INVALID_DATA_URL)
            }
        if (bytes.size.toLong() > ShareDataUrl.MAX_DECODED_BYTES) {
            throw ShareException(ShareErrorCode.PAYLOAD_TOO_LARGE)
        }
        if (!ShareDataUrl.hasImageSignature(ok.mimeType, bytes)) {
            throw ShareException(ShareErrorCode.INVALID_DATA_URL)
        }
        return ok to bytes
    }

    /** 共有画面を開く。メインスレッドで呼ぶ。 */
    private fun openShareSheet(call: PluginCall, activity: Activity, uri: Uri, text: String?) {
        val send =
            Intent(Intent.ACTION_SEND).apply {
                type = "image/*"
                putExtra(Intent.EXTRA_STREAM, uri)
                clipData = ClipData.newRawUri("", uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                if (text != null) putExtra(Intent.EXTRA_TEXT, text)
            }
        // 古い端末では chooser に ClipData と読み取り許可を付けないと受け側へ権限が渡らない
        val chooser =
            Intent.createChooser(send, null).apply {
                clipData = send.clipData
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
        try {
            activity.startActivity(chooser)
            call.resolve(JSObject().put("completed", true))
        } catch (e: ActivityNotFoundException) {
            call.reject(ShareErrorCode.SHARE_FAILED.message, ShareErrorCode.SHARE_FAILED.wire)
        }
    }

    private fun rejectOnMain(call: PluginCall, code: ShareErrorCode) {
        mainHandler.post { call.reject(code.message, code.wire) }
    }

    override fun handleOnDestroy() {
        worker.shutdown()
        super.handleOnDestroy()
    }

    /** バックグラウンドの検証で失敗したことを表す内部例外。 */
    private class ShareException(val code: ShareErrorCode) : Exception(code.wire)

    companion object {
        /** 権限の alias。`@CapacitorPlugin` の permissions 側の alias ("storage") と一致させる。 */
        private const val STORAGE_ALIAS = "storage"
    }
}
