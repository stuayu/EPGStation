/**
 * バックグラウンド音声への切替・前面復帰を映像の表示状態へ写すときのイベント名。
 * audioOnlyStarted: 背景音声へ切り替わった (映像ストリームは切られている)
 * resumeVideo: 前面へ戻った (映像を作り直す)
 */
export type BackgroundAudioVideoEvent = 'audioOnlyStarted' | 'resumeVideo';

/** 映像を止めている間に画面へ出す案内文 */
export const BACKGROUND_AUDIO_PLACEHOLDER_TEXT = 'バックグラウンドで音声を再生中です。前面に戻ると映像を再開します。';

/**
 * バックグラウンド音声のイベントを受けたあとの「映像を停止しているか」を返す。
 * 背景音声へ切り替わると停止し、前面へ戻ると再開する。
 * @param current: boolean 現在停止しているか
 * @param event: BackgroundAudioVideoEvent 受け取ったイベント
 * @return boolean 停止しているか
 */
export function nextVideoSuspended(current: boolean, event: BackgroundAudioVideoEvent): boolean {
    if (event === 'audioOnlyStarted') return true;
    if (event === 'resumeVideo') return false;

    return current;
}
