export interface CaptureThumbnailTarget {
    /** 返すファイルの絶対パス */
    filePath: string;
    mimeType: 'image/jpeg' | 'image/png';
}

export default interface ICaptureThumbnailModel {
    /**
     * 縮小版 (幅 480px の JPEG) を返す。初回は ffmpeg で作ってキャッシュする。
     * 生成できなければ原寸のファイルを返す (一覧が空欄にならないことを優先する)
     * @param capture: { sha256: string; filePath: string; mimeType: string }
     * @return Promise<CaptureThumbnailTarget>
     */
    getThumbnail(capture: { sha256: string; filePath: string; mimeType: string }): Promise<CaptureThumbnailTarget>;
}
