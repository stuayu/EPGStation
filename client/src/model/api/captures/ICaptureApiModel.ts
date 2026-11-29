import * as apid from '../../../../../api';

export default interface ICaptureApiModel {
    /**
     * キャプチャを検索する
     * @param option: apid.CaptureListOption
     * @return Promise<apid.CaptureListResult>
     */
    search(option: apid.CaptureListOption): Promise<apid.CaptureListResult>;
    /**
     * 1 件取得する
     * @param id: apid.CaptureId
     * @return Promise<apid.CaptureItem>
     */
    get(id: apid.CaptureId): Promise<apid.CaptureItem>;
    /**
     * お気に入り・タグを更新する
     * @param id: apid.CaptureId
     * @param option: apid.CaptureUpdateOption
     * @return Promise<apid.CaptureItem>
     */
    update(id: apid.CaptureId, option: apid.CaptureUpdateOption): Promise<apid.CaptureItem>;
    /**
     * 削除する
     * @param id: apid.CaptureId
     * @return Promise<void>
     */
    delete(id: apid.CaptureId): Promise<void>;
    /**
     * 画像を登録する (同じ画像が既にあれば既存を返す)
     * @param file: Blob 画像 (JPEG / PNG)
     * @param captionText: string | null
     * @return Promise<apid.CaptureUploadResult>
     */
    upload(file: Blob, captionText: string | null): Promise<apid.CaptureUploadResult>;
    /**
     * アルバム集計
     * @param by: apid.CaptureAlbumBy
     * @return Promise<apid.CaptureAlbumItems>
     */
    getAlbums(by: apid.CaptureAlbumBy): Promise<apid.CaptureAlbumItems>;
    /**
     * 撮影位置から録画を開く情報。録画が見つからなければ null
     * @param id: apid.CaptureId
     * @return Promise<apid.CaptureWatchTarget | null>
     */
    getWatchTarget(id: apid.CaptureId): Promise<apid.CaptureWatchTarget | null>;
    /**
     * 管理者限定の DB 再構築
     * @return Promise<apid.CaptureRebuildResult>
     */
    rebuild(): Promise<apid.CaptureRebuildResult>;
    /**
     * 画像の URL (相対パス)
     * @param id: apid.CaptureId
     * @return string
     */
    getFileUrl(id: apid.CaptureId): string;
    /**
     * 縮小版の URL (相対パス)
     * @param id: apid.CaptureId
     * @return string
     */
    getThumbnailUrl(id: apid.CaptureId): string;
}
