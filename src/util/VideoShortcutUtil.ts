export type KeyboardShortcutAction = 'togglePlay' | 'toggleMute' | 'togglePip' | 'nextEpisode';

export interface VideoShortcut {
    keys: string;
    description: string;
    /**
     * キーボードショートカット (KeyboardEvent.code) の別名。付いている項目は端末設定「キーボードショートカットを使う」が
     * OFF のとき一覧から外す。既存のキー (BaseVideo / DPlayer) と重ならないものだけに付ける
     */
    code?: string;
    action?: KeyboardShortcutAction;
    /** 録画のみの操作 (ライブの一覧から外す) */
    recordedOnly?: boolean;
}

/** 視聴プレーヤーの独自ショートカット一覧。 */
export const VIDEO_SHORTCUTS: VideoShortcut[] = [
    { keys: 'Space', description: '再生 / 一時停止' },
    { keys: '← / →', description: '録画を 5 秒戻す / 進める' },
    { keys: 'Ctrl + ← / →', description: '15 秒戻す / 進める' },
    { keys: 'Shift + ← / →', description: '30 秒戻す / 進める' },
    { keys: 'Ctrl + ↑ / ↓', description: '音量を上げる / 下げる' },
    { keys: 'Q', description: 'ミュート切り替え' },
    { keys: 'F', description: 'フルスクリーン切り替え' },
    { keys: 'E', description: 'PiP 切り替え' },
    { keys: 'Shift + C', description: 'キャプチャ' },
    { keys: 'D', description: 'コメント表示切り替え' },
    { keys: '+ / -', description: '再生速度を上げる / 下げる' },
    { keys: ',', description: '1 フレーム戻す' },
    { keys: '.', description: '1 フレーム進める' },
    { keys: '[ / ]', description: '前 / 次のチャプター' },
    { keys: 'c', description: '字幕切り替え' },
    { keys: 'i', description: '動画情報' },
    { keys: '?', description: 'この一覧を表示' },
    // キーボードショートカットの別名 (既存のキーと重ならないものだけ)。処理は client/src/util/media/KeyboardShortcutController.ts
    { keys: 'K', description: '再生 / 一時停止 (Space と同じ)', code: 'KeyK', action: 'togglePlay' },
    { keys: 'M', description: 'ミュート切り替え (Q と同じ)', code: 'KeyM', action: 'toggleMute' },
    { keys: 'P', description: 'PiP 切り替え (E と同じ)', code: 'KeyP', action: 'togglePip' },
    { keys: 'N', description: '次の話へ進む (録画のみ)', code: 'KeyN', action: 'nextEpisode', recordedOnly: true },
];

/**
 * 「?」ヘルプと設定画面に出す一覧を求める。キーボードショートカットの別名は設定が OFF のとき、ライブでは録画のみの操作を外す
 * @param options kind: 再生種別 / keyboardShortcutEnabled: 端末設定が有効か
 * @return VideoShortcut[]
 */
export function getVideoShortcutHelpItems(options: {
    kind: 'live' | 'recorded';
    keyboardShortcutEnabled: boolean;
}): VideoShortcut[] {
    return VIDEO_SHORTCUTS.filter(item => {
        if (item.code === undefined) return true;
        if (options.keyboardShortcutEnabled !== true) return false;
        return !(item.recordedOnly === true && options.kind === 'live');
    });
}

/** キーイベントが一覧にある操作かを判定する。処理側も一覧外のキーを受け付けない。 */
export function isListedVideoShortcut(event: {
    key: string;
    ctrlKey: boolean;
    shiftKey: boolean;
    metaKey?: boolean;
    altKey?: boolean;
}): boolean {
    if (event.metaKey === true || event.altKey === true) return false;
    if (event.ctrlKey === true && !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key))
        return false;
    let label = event.key;
    if (event.key.startsWith('Arrow')) {
        const horizontal = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
        if (event.ctrlKey === true && event.shiftKey === true) return false;
        if (event.ctrlKey === true) label = horizontal ? 'Ctrl + ← / →' : 'Ctrl + ↑ / ↓';
        else if (event.shiftKey === true) label = horizontal ? 'Shift + ← / →' : '';
        else label = horizontal ? '← / →' : '';
    } else if (event.key === ' ') label = 'Space';
    else if (event.key.length === 1 && /[a-z]/i.test(event.key)) {
        const key = event.key.toLowerCase();
        label = ['c', 'i'].includes(key) ? key : key.toUpperCase();
        if (key === 'c' && event.shiftKey === true) label = 'Shift + C';
    } else if (event.key === '[' || event.key === ']') label = '[ / ]';
    else if (event.key === '?') label = '?';
    else if (event.key === '+' || event.key === '-') label = '+ / -';
    return VIDEO_SHORTCUTS.some(shortcut => shortcut.keys === label);
}

/** Shift+C だけをキャプチャ操作として認識する。 */
export function isCaptureShortcut(event: { key: string; ctrlKey: boolean; shiftKey: boolean }): boolean {
    return event.key.toLowerCase() === 'c' && event.shiftKey === true && event.ctrlKey === false;
}
