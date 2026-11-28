import Capture from '../../db/entities/Capture';
import * as apid from '../../../api';

/** 検索条件 (API の入力を正規化した後の値) */
export interface CaptureSearchCondition {
    title?: string;
    titleExact?: string;
    seriesTitle?: string;
    seriesTitleExact?: string;
    episodeNumber?: number;
    channelName?: string;
    captionText?: string;
    tag?: string;
    favorite?: boolean;
    capturedFrom?: number;
    capturedTo?: number;
    broadcastFrom?: number;
    broadcastTo?: number;
    sort: apid.CaptureSortKey;
    order: 'asc' | 'desc';
    offset: number;
    limit: number;
}

/** アルバム集計用の最小限の列 */
export interface CaptureAlbumRow {
    id: number;
    seriesTitle: string | null;
    title: string | null;
    episodeNumber: number | null;
    capturedAt: number;
}

export default interface ICaptureDB {
    /**
     * id で 1 件取得する
     * @param id: apid.CaptureId
     * @return Promise<Capture | null>
     */
    findById(id: apid.CaptureId): Promise<Capture | null>;
    /**
     * sha256 で 1 件取得する (同一画像の重複判定)
     * @param sha256: string
     * @return Promise<Capture | null>
     */
    findBySha256(sha256: string): Promise<Capture | null>;
    /**
     * キャプチャ 1 件に付いたタグ一覧
     * @param captureId: apid.CaptureId
     * @return Promise<string[]>
     */
    findTags(captureId: apid.CaptureId): Promise<string[]>;
    /**
     * 複数キャプチャのタグをまとめて取得する
     * @param captureIds: apid.CaptureId[]
     * @return Promise<Map<apid.CaptureId, string[]>>
     */
    findTagsByCaptureIds(captureIds: apid.CaptureId[]): Promise<Map<apid.CaptureId, string[]>>;
    /**
     * キャプチャとタグを 1 トランザクションで追加する
     * @param capture: Capture
     * @param tags: string[]
     * @return Promise<apid.CaptureId> 追加した id
     */
    insertCapture(capture: Capture, tags: string[]): Promise<apid.CaptureId>;
    /**
     * お気に入りを更新する
     * @param id: apid.CaptureId
     * @param favorite: boolean
     * @return Promise<void>
     */
    updateFavorite(id: apid.CaptureId, favorite: boolean): Promise<void>;
    /**
     * タグを全置換する
     * @param captureId: apid.CaptureId
     * @param tags: string[]
     * @return Promise<void>
     */
    replaceTags(captureId: apid.CaptureId, tags: string[]): Promise<void>;
    /**
     * キャプチャとそのタグを削除する
     * @param id: apid.CaptureId
     * @return Promise<void>
     */
    deleteCapture(id: apid.CaptureId): Promise<void>;
    /**
     * ユーザーのキャプチャを検索する (件数付き)
     * @param userId: number | null
     * @param condition: CaptureSearchCondition
     * @return Promise<{ items: Capture[]; total: number }>
     */
    search(userId: number | null, condition: CaptureSearchCondition): Promise<{ items: Capture[]; total: number }>;
    /**
     * アルバム集計に使う行をユーザー分まとめて取得する
     * @param userId: number | null
     * @return Promise<CaptureAlbumRow[]>
     */
    findAlbumRows(userId: number | null): Promise<CaptureAlbumRow[]>;
    /**
     * 放送の program id (Mirakurun の番組 id) から録画を引く。同じ放送が複数あれば新しい録画
     * @param programId: number
     * @return Promise<{ recordedId: apid.RecordedId; startAt: number } | null>
     */
    findRecordedByProgramId(programId: number): Promise<{ recordedId: apid.RecordedId; startAt: number } | null>;
    /**
     * 録画が存在するか確認し、再生に使う動画ファイル id を返す (録画が無ければ null)
     * @param recordedId: apid.RecordedId
     * @return Promise<apid.VideoFileId | null | undefined> 録画が無いときは undefined、動画ファイルが無いときは null
     */
    findRecordedVideoFileId(recordedId: apid.RecordedId): Promise<apid.VideoFileId | null | undefined>;
}
