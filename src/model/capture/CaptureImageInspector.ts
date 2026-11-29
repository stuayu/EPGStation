import { createHash } from 'crypto';

/**
 * キャプチャ画像の検証。拡張子や Content-Type は信用せず、マジックバイトで JPEG / PNG を判定する。
 * 純粋関数だけを置く (Node の fs には依存しない)
 */

export type CaptureImageKind = 'jpeg' | 'png';

export interface CaptureImageInfo {
    kind: CaptureImageKind;
    mimeType: 'image/jpeg' | 'image/png';
    extension: 'jpg' | 'png';
    width: number | null;
    height: number | null;
}

// 1 枚の上限 (4K の PNG キャプチャでも十分余裕がある値)
export const CAPTURE_MAX_BYTES = 20 * 1024 * 1024;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * マジックバイトから画像種別を判定する
 * @param bytes: Uint8Array
 * @return CaptureImageKind | null JPEG / PNG 以外は null
 */
export const detectCaptureImageKind = (bytes: Uint8Array): CaptureImageKind | null => {
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
    if (bytes.length >= PNG_SIGNATURE.length && PNG_SIGNATURE.every((value, index) => bytes[index] === value))
        return 'png';

    return null;
};

/**
 * JPEG の SOF マーカーから幅と高さを読む。壊れていれば null
 * @param bytes: Uint8Array
 * @return { width: number; height: number } | null
 */
const readJpegSize = (bytes: Uint8Array): { width: number; height: number } | null => {
    let i = 2;
    while (i + 4 <= bytes.length) {
        if (bytes[i] !== 0xff) return null;
        const marker = bytes[i + 1];
        // 埋め草の 0xFF
        if (marker === 0xff) {
            i += 1;
            continue;
        }
        // 長さを持たないマーカー
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
            i += 2;
            continue;
        }
        // SOS / EOI に達したら画像サイズは出てこない
        if (marker === 0xda || marker === 0xd9) return null;
        const length = (bytes[i + 2] << 8) | bytes[i + 3];
        if (length < 2) return null;
        // SOF0-SOF15 のうち DHT (C4) / JPG (C8) / DAC (CC) を除く
        const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
        if (isSof && i + 9 <= bytes.length) {
            const height = (bytes[i + 5] << 8) | bytes[i + 6];
            const width = (bytes[i + 7] << 8) | bytes[i + 8];
            if (width > 0 && height > 0) return { width, height };

            return null;
        }
        i += 2 + length;
    }

    return null;
};

/**
 * PNG の IHDR から幅と高さを読む。壊れていれば null
 * @param bytes: Uint8Array
 * @return { width: number; height: number } | null
 */
const readPngSize = (bytes: Uint8Array): { width: number; height: number } | null => {
    if (bytes.length < 24) return null;
    // IHDR チャンク名は 12〜15 バイト目
    if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    if (width === 0 || height === 0) return null;

    return { width, height };
};

/**
 * 画像として受理できるかを判定し、種別・寸法を返す。JPEG / PNG 以外、サイズ上限超過は null
 * 寸法が読めない (壊れている) 場合も画像としては受理し、width / height を null にする
 * @param bytes: Uint8Array
 * @return CaptureImageInfo | null
 */
export const inspectCaptureImage = (bytes: Uint8Array): CaptureImageInfo | null => {
    if (bytes.length === 0 || bytes.length > CAPTURE_MAX_BYTES) return null;
    const kind = detectCaptureImageKind(bytes);
    if (kind === null) return null;
    const size = kind === 'jpeg' ? readJpegSize(bytes) : readPngSize(bytes);

    return {
        kind,
        mimeType: kind === 'jpeg' ? 'image/jpeg' : 'image/png',
        extension: kind === 'jpeg' ? 'jpg' : 'png',
        width: size?.width ?? null,
        height: size?.height ?? null,
    };
};

/**
 * 画像本体の sha256 (16 進小文字)
 * @param bytes: Uint8Array
 * @return string
 */
export const computeCaptureSha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/**
 * sha256 から保存ファイル名を作る。sha256 の形式を検査するので、任意の文字列がファイル名に入らない
 * @param sha256: string
 * @param extension: 'jpg' | 'png'
 * @return string
 */
export const buildCaptureStoredName = (sha256: string, extension: 'jpg' | 'png'): string => {
    if (/^[0-9a-f]{64}$/u.test(sha256) === false) throw new Error('InvalidCaptureSha256');

    return `${sha256}.${extension}`;
};
