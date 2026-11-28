import { getNativeCaptureSourceRect } from '@/util/NativeDanmakuRenderer';

/** ネイティブ映像から取得した 1 フレーム (JPEG の data URL と画素数) */
export interface NativeCaptureFrame {
    dataUrl: string;
    width: number;
    height: number;
}

/**
 * 映像フレームの上に弾幕の canvas を重ね、JPEG の data URL を返す。
 * 弾幕は映像と同じ contain の矩形へ合わせる。弾幕が無い (null / 空) ときは映像だけを返す。
 * @param frame 映像フレーム
 * @param overlay 弾幕の canvas。無ければ null
 * @return 合成後の JPEG data URL
 */
export async function composeNativeCapture(frame: NativeCaptureFrame, overlay: HTMLCanvasElement | null): Promise<string> {
    const image = new Image();
    image.src = frame.dataUrl;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = frame.width;
    canvas.height = frame.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('映像を合成できません');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    if (overlay && overlay.width > 0 && overlay.height > 0) {
        const rect = getNativeCaptureSourceRect(overlay.width, overlay.height, canvas.width, canvas.height);
        context.drawImage(overlay, rect.x, rect.y, rect.width, rect.height, 0, 0, canvas.width, canvas.height);
    }

    return canvas.toDataURL('image/jpeg', 0.92);
}
