import { getNativeCaptureSourceRect } from '@/util/NativeDanmakuRenderer';
import {
    buildCaptureMetadataBundle,
    bytesToBlob,
    bytesToDataUrl,
    CaptureSnapshot,
    CaptureImageFormat,
    dataUrlToBytes,
    embedCaptureMetadata,
    exportCanvas,
    planCaptureEncoding,
} from '@/util/capture/CaptureManager';

/** ネイティブ映像から取得した 1 フレーム (JPEG の data URL と画素数) */
export interface NativeCaptureFrame {
    dataUrl: string;
    width: number;
    height: number;
}

/** KonomiTV 互換 EXIF を入れるときの材料。渡さない (null) 場合は EXIF を入れない */
export interface NativeCaptureMetadataOptions {
    snapshot: CaptureSnapshot;
    software: string | null;
}

// 映像の再圧縮に使う品質 (従来のネイティブキャプチャと同じ)
const NATIVE_JPEG_QUALITY = 0.92;

/** 弾幕の canvas が映像へ重ねられるだけの大きさを持つか */
function hasVisibleOverlay(overlay: HTMLCanvasElement | null): overlay is HTMLCanvasElement {
    return overlay !== null && overlay.width > 0 && overlay.height > 0;
}

/**
 * 取得した JPEG を Canvas で描き直し、弾幕を重ねて JPEG にする。弾幕が無いときは呼ばない (二重圧縮を避けるため)。
 */
async function redrawNativeFrameWithOverlay(frame: NativeCaptureFrame, overlay: HTMLCanvasElement | null, format: CaptureImageFormat): Promise<Uint8Array> {
    const image = await createImageBitmap(bytesToBlob(dataUrlToBytes(frame.dataUrl), 'image/jpeg'));
    try {
        const canvas = document.createElement('canvas');
        canvas.width = frame.width;
        canvas.height = frame.height;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('映像を合成できません');
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        if (overlay !== null) {
            const rect = getNativeCaptureSourceRect(overlay.width, overlay.height, canvas.width, canvas.height);
            context.drawImage(overlay, rect.x, rect.y, rect.width, rect.height, 0, 0, canvas.width, canvas.height);
        }
        const blob = await exportCanvas(canvas, format === 'png' ? 'image/png' : 'image/jpeg', NATIVE_JPEG_QUALITY);

        return new Uint8Array(await blob.arrayBuffer());
    } finally {
        image.close();
    }
}

/**
 * 映像フレームの上に弾幕を重ね、JPEG のバイト列を返す。
 * 弾幕が無いときは取得した JPEG をそのまま使う (Canvas で再圧縮しない)。
 * `metadata` を渡すと、弾幕の有無に応じた合成フラグで KonomiTV 互換 EXIF を入れる。
 * @param frame 映像フレーム
 * @param overlay 弾幕の canvas。無ければ null
 * @param metadata EXIF の材料。null なら EXIF を入れない
 * @return Promise<Uint8Array> JPEG のバイト列
 */
export async function composeNativeCaptureBytes(
    frame: NativeCaptureFrame,
    overlay: HTMLCanvasElement | null,
    metadata: NativeCaptureMetadataOptions | null,
    format: CaptureImageFormat = 'jpeg',
): Promise<Uint8Array> {
    const hasOverlay = hasVisibleOverlay(overlay);
    const plan = planCaptureEncoding({ isJpegFrame: true, hasOverlay, format });
    const jpeg = plan === 'reuse-jpeg' ? dataUrlToBytes(frame.dataUrl) : await redrawNativeFrameWithOverlay(frame, hasOverlay ? overlay : null, format);
    if (metadata === null || format === 'png') return jpeg;

    const composited = { caption: false, superimpose: false, comment: hasOverlay };
    const bundle = buildCaptureMetadataBundle(metadata.snapshot, composited);

    return embedCaptureMetadata(jpeg, metadata.snapshot, bundle, metadata.software).bytes;
}

/**
 * 映像フレームの上に弾幕を重ね、JPEG の data URL を返す。
 * 弾幕が無く EXIF も不要なら、取得した data URL をそのまま返す (復号・再圧縮をしない)。
 * @param frame 映像フレーム
 * @param overlay 弾幕の canvas。無ければ null
 * @param metadata EXIF の材料。省略 (null) なら EXIF を入れない
 * @return 合成後の JPEG data URL
 */
export async function composeNativeCapture(
    frame: NativeCaptureFrame,
    overlay: HTMLCanvasElement | null,
    metadata: NativeCaptureMetadataOptions | null = null,
    format: CaptureImageFormat = 'jpeg',
): Promise<string> {
    const plan = planCaptureEncoding({ isJpegFrame: true, hasOverlay: hasVisibleOverlay(overlay), format });
    if (plan === 'reuse-jpeg' && metadata === null) return frame.dataUrl;

    return bytesToDataUrl(await composeNativeCaptureBytes(frame, overlay, metadata, format), format === 'png' ? 'image/png' : 'image/jpeg');
}
