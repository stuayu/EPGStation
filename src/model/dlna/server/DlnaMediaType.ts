import * as path from 'path';

/**
 * 録画ファイルの MIME type。MP4 だけ video/mp4 とし、それ以外 (TS) は video/mpeg とする
 * @param filePath: string
 * @return string
 */
export const dlnaMimeTypeForPath = (filePath: string): string => {
    const extension = path.extname(filePath).toLowerCase();
    return extension === '.mp4' || extension === '.m4v' ? 'video/mp4' : 'video/mpeg';
};

/**
 * サムネイルの format (jpeg / webp 等) から MIME type を決める
 * @param format: string
 * @return string
 */
export const dlnaImageMimeType = (format: string): string => {
    return format.toLowerCase() === 'webp' ? 'image/webp' : 'image/jpeg';
};
