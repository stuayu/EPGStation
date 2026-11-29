import * as apid from '../../../../../api';
import { CaptureFilterState, CaptureLibraryMode } from './CaptureLibraryQuery';

export default interface ICapturesState {
    // 画面の条件・表示状態 (画面を離れても保持する)
    filter: CaptureFilterState;
    mode: CaptureLibraryMode;
    items: apid.CaptureItem[];
    total: number;
    albums: apid.CaptureAlbumItem[];
    selectedIds: number[];
    isLoading: boolean;

    /**
     * 条件に合う先頭ページを取り直す
     * @return Promise<void>
     */
    fetchItems(): Promise<void>;
    /**
     * 次のページを追加で読む
     * @return Promise<void>
     */
    loadMore(): Promise<void>;
    /**
     * アルバム (現在のモード) を集計する
     * @return Promise<void>
     */
    fetchAlbums(): Promise<void>;
    /**
     * アルバムを開く (完全一致の条件にして一覧へ戻る)
     * @param album: apid.CaptureAlbumItem
     * @return Promise<void>
     */
    openAlbum(album: apid.CaptureAlbumItem): Promise<void>;
    /**
     * アルバムの条件を外す
     * @return Promise<void>
     */
    clearAlbum(): Promise<void>;
    /**
     * お気に入り・タグを更新し、一覧の行を差し替える
     * @param id: apid.CaptureId
     * @param option: apid.CaptureUpdateOption
     * @return Promise<apid.CaptureItem>
     */
    updateItem(id: apid.CaptureId, option: apid.CaptureUpdateOption): Promise<apid.CaptureItem>;
    /**
     * 選んだものを削除する (1 件ずつ。失敗した時点で止め、それまでの削除は反映する)
     * @param ids: apid.CaptureId[]
     * @return Promise<number> 削除できた件数
     */
    deleteItems(ids: apid.CaptureId[]): Promise<number>;
    /**
     * 画像を登録し、一覧を取り直す
     * @param file: Blob
     * @param captionText: string | null
     * @return Promise<apid.CaptureUploadResult>
     */
    uploadFile(file: Blob, captionText: string | null): Promise<apid.CaptureUploadResult>;
    /**
     * 保存先から DB を再構築する (管理者限定)。終わったら一覧を取り直す
     * @return Promise<apid.CaptureRebuildResult>
     */
    rebuild(): Promise<apid.CaptureRebuildResult>;
    /**
     * 撮影位置から録画を開く情報
     * @param id: apid.CaptureId
     * @return Promise<apid.CaptureWatchTarget | null>
     */
    getWatchTarget(id: apid.CaptureId): Promise<apid.CaptureWatchTarget | null>;
    /**
     * 画像の URL
     * @param id: apid.CaptureId
     * @return string
     */
    getFileUrl(id: apid.CaptureId): string;
    /**
     * 縮小版の URL
     * @param id: apid.CaptureId
     * @return string
     */
    getThumbnailUrl(id: apid.CaptureId): string;
    /**
     * 1 ページあたりの件数
     * @return number
     */
    getPageSize(): number;
}
