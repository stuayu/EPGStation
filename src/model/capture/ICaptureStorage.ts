/** 走査で見つかった画像ファイル 1 件 */
export interface CaptureScanEntry {
    /** captureStorageRoot からの相対パス (区切りは OS のもの) */
    relativePath: string;
    absolutePath: string;
    size: number;
    mtimeMs: number;
}

export default interface ICaptureStorage {
    /**
     * 保存先ディレクトリの絶対パス
     * @return string
     */
    getRootDir(): string;
    /**
     * 画像をアトミックに書き込む (一時ファイルへ書いてから改名する)
     * @param bytes: Uint8Array
     * @param storedName: string sha256 から作った保存名
     * @return Promise<string> 相対パス (DB に保存する値)
     */
    saveImage(bytes: Uint8Array, storedName: string): Promise<string>;
    /**
     * 相対パスを絶対パスへ解決する。root の外へ出る値・不正な値は null
     * @param relativePath: string
     * @return string | null
     */
    resolveFilePath(relativePath: string): string | null;
    /**
     * 画像ファイルを削除する。存在しなければ何もしない
     * @param relativePath: string
     * @return Promise<void>
     */
    removeImage(relativePath: string): Promise<void>;
    /**
     * 保存先を再帰的に走査する。`.` で始まるファイル・ディレクトリ (一時ファイル・サムネイル) は対象外
     * @return AsyncGenerator<CaptureScanEntry>
     */
    scanImages(): AsyncGenerator<CaptureScanEntry>;
    /**
     * サムネイルキャッシュのパス (保存先直下の .thumbnails)。ディレクトリは作って返す
     * @param sha256: string
     * @return Promise<string>
     */
    getThumbnailCachePath(sha256: string): Promise<string>;
}
