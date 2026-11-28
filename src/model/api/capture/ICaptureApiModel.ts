import * as apid from '../../../../api';
import { CaptureThumbnailTarget } from '../../capture/ICaptureThumbnailModel';

export default interface ICaptureApiModel {
    /**
     * 画像をキャプチャライブラリへ登録する。同一画像 (sha256) が既にあれば既存を返す (所有者が別なら CaptureAlreadyExists)
     * @param userId: number | null
     * @param bytes: Uint8Array 画像本体
     * @param option: { captionText: string | null }
     * @return Promise<apid.CaptureUploadResult>
     */
    upload(
        userId: number | null,
        bytes: Uint8Array,
        option: { captionText: string | null },
    ): Promise<apid.CaptureUploadResult>;
    /**
     * ログインユーザーのキャプチャを検索する
     * @param userId: number | null
     * @param option: apid.CaptureListOption
     * @return Promise<apid.CaptureListResult>
     */
    search(userId: number | null, option: apid.CaptureListOption): Promise<apid.CaptureListResult>;
    /**
     * 1 件取得する。他人のものは存在しないものとして CaptureIsNull を投げる
     * @param userId: number | null
     * @param id: apid.CaptureId
     * @return Promise<apid.CaptureItem>
     */
    getItem(userId: number | null, id: apid.CaptureId): Promise<apid.CaptureItem>;
    /**
     * 画像ファイルの配信先を返す
     * @param userId: number | null
     * @param id: apid.CaptureId
     * @return Promise<{ filePath: string; mimeType: string }>
     */
    getFileTarget(userId: number | null, id: apid.CaptureId): Promise<{ filePath: string; mimeType: string }>;
    /**
     * 縮小版の配信先を返す
     * @param userId: number | null
     * @param id: apid.CaptureId
     * @return Promise<CaptureThumbnailTarget>
     */
    getThumbnailTarget(userId: number | null, id: apid.CaptureId): Promise<CaptureThumbnailTarget>;
    /**
     * お気に入り・タグを更新する
     * @param userId: number | null
     * @param id: apid.CaptureId
     * @param option: apid.CaptureUpdateOption
     * @return Promise<apid.CaptureItem>
     */
    update(userId: number | null, id: apid.CaptureId, option: apid.CaptureUpdateOption): Promise<apid.CaptureItem>;
    /**
     * 削除する (DB の行・タグ・画像・サムネイルキャッシュ)
     * @param userId: number | null
     * @param id: apid.CaptureId
     * @return Promise<void>
     */
    delete(userId: number | null, id: apid.CaptureId): Promise<void>;
    /**
     * アルバム (シリーズ別・番組別・話数別) の集計
     * @param userId: number | null
     * @param by: apid.CaptureAlbumBy
     * @return Promise<apid.CaptureAlbumItems>
     */
    getAlbums(userId: number | null, by: apid.CaptureAlbumBy): Promise<apid.CaptureAlbumItems>;
    /**
     * 撮影位置から録画を開くための情報を返す。確定できなければ null
     * @param userId: number | null
     * @param id: apid.CaptureId
     * @return Promise<apid.CaptureWatchTarget | null>
     */
    getWatchTarget(userId: number | null, id: apid.CaptureId): Promise<apid.CaptureWatchTarget | null>;
    /**
     * 保存先を走査し EXIF から DB を再構築する (既に登録済みの画像は触らない)。管理者限定
     * @param userId: number | null 追加する行の所有者
     * @return Promise<apid.CaptureRebuildResult>
     */
    rebuild(userId: number | null): Promise<apid.CaptureRebuildResult>;
}
