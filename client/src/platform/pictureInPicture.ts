import { onAppPictureInPicture } from './EpgsApp';
import { getNativeOs, onNativePlayerPictureInPicture } from './NativePlayer';
import { parsePictureInPictureActive } from './pictureInPictureUtils';
import type { PluginListenerHandle } from '@capacitor/core';

/**
 * PiP の出入りを購読する。Android は EpgsApp の `pip`、iOS はネイティブプレイヤーの `pip` を使う。Web では何もしない。
 * 戻り値の関数で購読を解除する。購読の開始が解除より後に終わった場合も、ハンドルを必ず解放する。
 * @param listener: (active: boolean) => void PiP 中かどうかの受け取り関数
 * @return () => void 購読解除関数
 */
export function subscribePictureInPicture(listener: (active: boolean) => void): () => void {
    const os = getNativeOs();
    if (os === 'web') return () => {};

    const handler = (data: unknown): void => listener(parsePictureInPictureActive(data));
    const subscribing: Promise<PluginListenerHandle> = os === 'android' ? onAppPictureInPicture(handler) : onNativePlayerPictureInPicture(handler);

    let removed = false;
    let handle: PluginListenerHandle | null = null;
    subscribing
        .then(h => {
            if (removed) {
                h.remove().catch(err => console.error(err));
            } else {
                handle = h;
            }
        })
        .catch(err => console.error(err));

    return () => {
        removed = true;
        if (handle !== null) handle.remove().catch(err => console.error(err));
    };
}
