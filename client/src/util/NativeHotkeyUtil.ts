import { PLAYER_PLAYBACK_SPEEDS } from './PlayerPlaybackSpeeds';

/**
 * ネイティブプレイヤーのキーボード操作。DPlayer の標準ホットキーと BaseVideo.handleExtraHotkey の独自キーに合わせる。
 * 判定だけを純粋関数で持ち、実際の再生操作は NativeVideo が行う。
 * K / M / P / N は KeyboardShortcutController (全プレイヤー共通) が処理するため、ここでは扱わない。
 */

export type NativeHotkeyAction =
    | { kind: 'togglePlay' }
    | { kind: 'seek'; deltaSec: number }
    | { kind: 'frameStep'; direction: 1 | -1 }
    | { kind: 'volume'; delta: number }
    | { kind: 'mute' }
    | { kind: 'fullscreen' }
    | { kind: 'pip' }
    | { kind: 'capture' }
    | { kind: 'comments' }
    | { kind: 'rate'; direction: 1 | -1 }
    | { kind: 'chapter'; direction: 1 | -1 }
    | { kind: 'stats' };

/** 判定に必要な KeyboardEvent の項目 */
export interface NativeHotkeyEventLike {
    key: string;
    shiftKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
    metaKey: boolean;
    repeat?: boolean;
}

/** 1 フレーム (秒)。DPlayer の `,` `.` と同じく約 1/30 秒 */
export const NATIVE_FRAME_STEP_SEC = 1 / 30;
/** 音量の 1 段 (0〜1) */
export const NATIVE_VOLUME_STEP = 0.05;

/** 押しっぱなしで連続させない操作 (トグル系) */
const TOGGLE_KINDS: ReadonlyArray<NativeHotkeyAction['kind']> = ['togglePlay', 'mute', 'fullscreen', 'pip', 'capture', 'comments', 'stats'];

/**
 * キーを操作へ対応付ける。対象外・修飾キーの組み合わせが合わないキーは null。
 * ライブでは録画専用の操作 (シーク・コマ送り・チャプター) を null にする。
 * @param event キーイベントの項目
 * @param isLive ライブ再生か
 * @return NativeHotkeyAction | null
 */
export function resolveNativeHotkey(event: NativeHotkeyEventLike, isLive: boolean): NativeHotkeyAction | null {
    if (event.altKey || event.metaKey) return null;

    // 矢印キー: 左右は録画のシーク (Ctrl 15 秒 / Shift 30 秒 / 素 5 秒)、上下は Ctrl で音量
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        if (event.ctrlKey && event.shiftKey) return null;
        if (isLive) return null;
        const sign = event.key === 'ArrowRight' ? 1 : -1;
        const seconds = event.ctrlKey ? 15 : event.shiftKey ? 30 : 5;
        return { kind: 'seek', deltaSec: sign * seconds };
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        if (!event.ctrlKey || event.shiftKey) return null;
        return { kind: 'volume', delta: event.key === 'ArrowUp' ? NATIVE_VOLUME_STEP : -NATIVE_VOLUME_STEP };
    }

    // 以降は修飾キーなし (Shift + C のキャプチャを除く)
    if (event.ctrlKey) return null;
    const action = resolvePlainKey(event, isLive);
    if (action === null) return null;
    if (event.repeat === true && TOGGLE_KINDS.includes(action.kind)) return null;

    return action;
}

function resolvePlainKey(event: NativeHotkeyEventLike, isLive: boolean): NativeHotkeyAction | null {
    if (event.key === ' ') return event.shiftKey ? null : { kind: 'togglePlay' };
    if (event.key === '+' || event.key === '-') {
        return { kind: 'rate', direction: event.key === '+' ? 1 : -1 };
    }
    if (event.key === ',' || event.key === '.') {
        if (isLive) return null;
        return { kind: 'frameStep', direction: event.key === '.' ? 1 : -1 };
    }
    if (event.key === '[' || event.key === ']') {
        if (isLive) return null;
        return { kind: 'chapter', direction: event.key === ']' ? 1 : -1 };
    }
    if (event.shiftKey) {
        // Shift + C のキャプチャ (他の Shift 併用は対象外)
        return event.key.toLowerCase() === 'c' ? { kind: 'capture' } : null;
    }
    switch (event.key.toLowerCase()) {
        case 'q':
            return { kind: 'mute' };
        case 'f':
            return { kind: 'fullscreen' };
        case 'e':
            return { kind: 'pip' };
        case 'd':
            return { kind: 'comments' };
        case 'i':
            return { kind: 'stats' };
        default:
            return null;
    }
}

/** コマ送り・戻しの移動先。動かない場合は null */
export interface NativeFrameStepTarget {
    /** 論理位置 (秒) */
    target: number;
    /** ネイティブのシークへ渡す再生時計の値 (論理位置から開始位置を引いた相対値) */
    playerPositionSec: number;
}

/**
 * コマ送り・戻しの移動先を決める (1/30 秒単位の移動だけを対象にする)。
 * iOS の録画 HLS は開始位置 (hlsOffset) からの相対時計で、再読み込みの開始位置は整数秒へ丸められる。
 * 1/30 秒の移動を再読み込みで行うと位置が動かない (戻すと最大 1 秒戻る) ため、読み込み済みの映像の中をネイティブのシークで動かす。
 * 開始位置より手前へは行けないので、開始位置で止める (読み直すと 1 秒ぶん戻ってしまう)。
 * @param input.position 現在の論理位置 (秒)
 * @param input.deltaSec 動かす秒数 (負なら戻る)
 * @param input.hlsOffset 再生時計の開始位置 (iOS の録画 HLS 以外は 0)
 * @param input.durationSec 動画の長さ (不明なら 0 以下)
 * @return NativeFrameStepTarget | null 動かすときの移動先。動かないときは null
 */
export function resolveNativeFrameStep(input: { position: number; deltaSec: number; hlsOffset: number; durationSec: number }): NativeFrameStepTarget | null {
    const raw = input.position + input.deltaSec;
    const upper = input.durationSec > 0 ? Math.min(raw, input.durationSec) : raw;
    const target = Math.max(input.hlsOffset > 0 ? input.hlsOffset : 0, Math.max(0, upper));
    if (target === input.position) return null;

    return { target, playerPositionSec: target - input.hlsOffset };
}

/**
 * 現在の速度から 1 段上下の速度を求める。現在値に最も近い段を基準にし、端では動かさない。
 * @param current 現在の再生速度
 * @param direction 1 で上げる、-1 で下げる
 * @return 次の速度
 */
export function nextPlaybackRate(current: number, direction: 1 | -1): number {
    const speeds = PLAYER_PLAYBACK_SPEEDS;
    let nearest = 0;
    for (let i = 1; i < speeds.length; i++) {
        if (Math.abs(speeds[i] - current) < Math.abs(speeds[nearest] - current)) nearest = i;
    }
    const index = Math.max(0, Math.min(speeds.length - 1, nearest + direction));

    return speeds[index];
}

/** チャプター移動に使うチャプターの最小形 */
export interface NativeChapterPoint {
    startAt: number;
}

/**
 * `]` は現在位置より後の最初のチャプター、`[` は現在位置より前のチャプターへ移る。
 * `[` は再生位置がチャプター開始から 2 秒以上進んでいれば、その開始位置へ戻す (DPlayer と同じく先頭へ戻す挙動)。
 * @param chapters チャプター一覧 (順不同でよい)
 * @param position 現在位置 (秒)
 * @param direction 1 で次、-1 で前
 * @return 移動先 (秒)。移動先が無ければ null
 */
export function findChapterJumpTarget(chapters: readonly NativeChapterPoint[], position: number, direction: 1 | -1): number | null {
    const starts = chapters.map(chapter => chapter.startAt).filter(start => Number.isFinite(start) && start >= 0).sort((a, b) => a - b);
    if (starts.length === 0) return null;
    if (direction > 0) {
        const next = starts.find(start => start > position + 0.5);
        return next ?? null;
    }
    const current = [...starts].reverse().find(start => start < position - 2);
    if (current !== undefined) return current;
    // 直前のチャプターの先頭に近いときは、さらに前のチャプターへ移る
    const before = [...starts].reverse().find(start => start < position - 0.5);
    return before ?? 0;
}
