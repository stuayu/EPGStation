package io.github.stuayu.epgstation.share

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import java.io.File
import java.io.IOException

/** 画像を端末のギャラリー (`Pictures/EPGStation`) へ保存する。バックグラウンドスレッドで呼ぶ。 */
internal object ShareMediaStore {
    /** 保存先の相対ディレクトリ (API 29+ の RELATIVE_PATH)。 */
    const val RELATIVE_DIR = "Pictures/EPGStation"

    /**
     * 画像を保存し、MediaStore の content URI を返す。
     *
     * API 29 以上は権限不要で `RELATIVE_PATH` へ書き、書き込み完了まで `IS_PENDING` で隠す。 API 28 以下は呼び出し前に
     * `WRITE_EXTERNAL_STORAGE` の許可を確認しておくこと。
     *
     * @param context コンテキスト
     * @param fileName 保存するファイル名 (`ShareFileName.sanitize` 済み)
     * @param mimeType MIME 型
     * @param bytes 画像のバイト列
     * @return 保存先の URI
     * @throws IOException 保存に失敗したとき
     */
    fun saveImage(context: Context, fileName: String, mimeType: String, bytes: ByteArray): Uri {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            saveWithRelativePath(context, fileName, mimeType, bytes)
        } else {
            saveWithDataPath(context, fileName, mimeType, bytes)
        }
    }

    /** API 29 以上: RELATIVE_PATH + IS_PENDING で保存する。 */
    private fun saveWithRelativePath(
        context: Context,
        fileName: String,
        mimeType: String,
        bytes: ByteArray,
    ): Uri {
        val resolver = context.contentResolver
        val values =
            ContentValues().apply {
                put(MediaStore.Images.Media.DISPLAY_NAME, fileName)
                put(MediaStore.Images.Media.MIME_TYPE, mimeType)
                put(MediaStore.Images.Media.RELATIVE_PATH, RELATIVE_DIR)
                put(MediaStore.Images.Media.IS_PENDING, 1)
            }
        val uri =
            resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                ?: throw IOException("MediaStore insert failed")
        try {
            val stream =
                resolver.openOutputStream(uri) ?: throw IOException("MediaStore stream unavailable")
            stream.use { it.write(bytes) }
            val done = ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }
            resolver.update(uri, done, null, null)
            return uri
        } catch (e: Exception) {
            // 書き込みに失敗した行を残すと、ギャラリーに壊れた画像が出るため消す
            resolver.delete(uri, null, null)
            throw e
        }
    }

    /**
     * API 28 以下: 公開 Pictures 配下へ直接書いてから MediaStore へ登録する。
     *
     * 同名の既存ファイルは上書きせず連番を付ける。
     */
    @Suppress("DEPRECATION")
    private fun saveWithDataPath(
        context: Context,
        fileName: String,
        mimeType: String,
        bytes: ByteArray,
    ): Uri {
        val dir =
            File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES),
                "EPGStation",
            )
        if (!dir.isDirectory && !dir.mkdirs()) throw IOException("Pictures directory unavailable")
        val name = ShareFileName.dedupe(fileName) { File(dir, it).exists() }
        val file = File(dir, name)
        file.writeBytes(bytes)
        val values =
            ContentValues().apply {
                put(MediaStore.Images.Media.DISPLAY_NAME, name)
                put(MediaStore.Images.Media.MIME_TYPE, mimeType)
                put(MediaStore.Images.Media.DATA, file.absolutePath)
            }
        return try {
            context.contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                ?: Uri.fromFile(file)
        } catch (_: Exception) {
            // ギャラリーへの登録に失敗しても、ファイル自体は保存できている
            Uri.fromFile(file)
        }
    }
}
