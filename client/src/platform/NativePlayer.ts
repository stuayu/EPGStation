import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';

/** ネイティブ映像プレイヤー (Android: ExoPlayer / iOS: AVPlayer) の読み込み指定 */
export interface NativePlayerLoadOptions {
    /** ゲートウェイ相対のパス (`/` で始まること) */
    path: string;
    positionSec?: number;
    autoplay?: boolean;
}

/** 映像を載せる矩形 (CSS ピクセル、WebView 基準) */
export interface NativePlayerRect {
    x: number;
    y: number;
    width: number;
    height: number;
}

/** 再生時計。`clock` イベントと getClock() が返す */
export interface NativePlayerClock {
    positionSec: number;
    playing: boolean;
    buffering: boolean;
    durationSec: number | null;
}

/** 映像・デコーダの統計。取れない値は null */
export interface NativePlayerStats {
    decoderName: string | null;
    videoFormat: { mime?: string | null; width: number | null; height: number | null; frameRate?: number | null } | null;
    droppedFrames: number | null;
    totalFrames: number | null;
    bufferedSec?: number;
    indicatedBitrate?: number | null;
}

export interface NativeCaptureOptions {
    format?: 'jpeg' | 'png';
    quality?: number;
    maxWidth?: number;
}

export interface NativeCaptureResult {
    dataUrl: string;
    width: number;
    height: number;
    positionSec: number;
    scaled: boolean;
}

/** `state` イベントの状態 */
export type NativePlayerState = 'buffering' | 'ready' | 'ended' | 'error';

/** `error` イベント。NO_DECODER は端末に再生できるデコーダが無いこと */
export interface NativePlayerError {
    code: string;
    message: string;
}

/** `pip` は PiP の出入り (値は `{ active: boolean }`) */
export type NativePlayerEventName = 'state' | 'clock' | 'error' | 'pip' | 'timedMetadata';

/** ネイティブ映像プレイヤーのプラグイン API (ネイティブ側の実装と対応する) */
export interface NativePlayerPlugin {
    load(options: NativePlayerLoadOptions): Promise<void>;
    setRect(rect: NativePlayerRect): Promise<void>;
    play(): Promise<void>;
    pause(): Promise<void>;
    seek(options: { positionSec: number }): Promise<void>;
    setRate(options: { rate: number }): Promise<void>;
    setVolume(options: { volume: number }): Promise<void>;
    selectAudioTrack(options: { index: number }): Promise<void>;
    getControls(): Promise<{ audioTracks: number; pip: boolean }>;
    enterPip(): Promise<void>;
    /** 全画面の出入り (横向きへの回転とシステムバーの表示切替)。古いアプリには無い */
    setFullscreen(options: { enabled: boolean; backgroundOnly?: boolean }): Promise<void>;
    syncLive(): Promise<void>;
    getClock(): Promise<NativePlayerClock>;
    getStats(): Promise<NativePlayerStats>;
    captureFrame(options: NativeCaptureOptions): Promise<NativeCaptureResult>;
    release(): Promise<void>;
    addListener(event: NativePlayerEventName, listener: (data: unknown) => void): Promise<PluginListenerHandle>;
}

const noop: NativePlayerPlugin = {
    async load() {},
    async setRect() {},
    async play() {},
    async pause() {},
    async seek() {},
    async setRate() {},
    async setVolume() {},
    async selectAudioTrack() {},
    async getControls() {
        return { audioTracks: 0, pip: false };
    },
    async enterPip() {},
    async setFullscreen() {},
    async syncLive() {},
    async getClock() {
        return { positionSec: 0, playing: false, buffering: false, durationSec: null };
    },
    async getStats() {
        return { decoderName: null, videoFormat: null, droppedFrames: null, totalFrames: null };
    },
    async captureFrame() {
        throw new Error('Native capture is unavailable on Web');
    },
    async release() {},
    async addListener() {
        return {
            async remove() {},
        };
    },
};

const EpgsNativePlayer: NativePlayerPlugin = Capacitor.isNativePlatform() ? registerPlugin<NativePlayerPlugin>('EpgsNativePlayer') : noop;

/** 画面側が出し分けに使う OS 種別。web は通常のブラウザ */
export type NativeOs = 'android' | 'ios' | 'web';

/**
 * 実行中の OS を返す。Capacitor を画面側から直接参照しないための窓口。
 * @return NativeOs OS 種別
 */
export function getNativeOs(): NativeOs {
    const platform = Capacitor.getPlatform();

    return platform === 'android' || platform === 'ios' ? platform : 'web';
}

/**
 * 映像の矩形を通知する。失敗しても画面操作は止めない。
 * @param rect: NativePlayerRect 矩形
 * @return Promise<void>
 */
export function setNativeRect(rect: NativePlayerRect): Promise<void> {
    return EpgsNativePlayer.setRect(rect);
}

/**
 * ネイティブプレイヤーへ読み込み指示を出す。既存のプレイヤーは破棄される。
 * @param options: NativePlayerLoadOptions 読み込み指定
 * @return Promise<void>
 */
export function loadNativePlayer(options: NativePlayerLoadOptions): Promise<void> {
    return EpgsNativePlayer.load(options);
}

/**
 * 再生を開始する
 * @return Promise<void>
 */
export function playNativePlayer(): Promise<void> {
    return EpgsNativePlayer.play();
}

/**
 * 一時停止する
 * @return Promise<void>
 */
export function pauseNativePlayer(): Promise<void> {
    return EpgsNativePlayer.pause();
}

/** 再生位置を秒単位で変更する。 */
export function seekNativePlayer(positionSec: number): Promise<void> {
    return EpgsNativePlayer.seek({ positionSec });
}

/** 選択可能なネイティブ操作を取得する。 */
export function getNativeControls(): Promise<{ audioTracks: number; pip: boolean }> {
    return EpgsNativePlayer.getControls();
}

/** ネイティブメディアの音声トラックを選ぶ。 */
export function selectNativeAudioTrack(index: number): Promise<void> {
    return EpgsNativePlayer.selectAudioTrack({ index });
}

/** ネイティブの PiP を開始する。 */
export function enterNativePip(): Promise<void> {
    return EpgsNativePlayer.enterPip();
}

/**
 * ネイティブの全画面の出入りを端末へ反映する (横向きへの回転・システムバーの表示切替)。
 * 古いアプリなど、ネイティブ側が対応しない場合は何もしない (CSS の全画面表示だけが効く)。
 * @param enabled true で全画面に入る
 * @param backgroundOnly true で余白の色だけを切り替え、向きとバーは変えない (iOS のみ)
 */
export async function setNativeFullscreen(enabled: boolean, backgroundOnly = false): Promise<void> {
    try {
        await EpgsNativePlayer.setFullscreen(backgroundOnly ? { enabled, backgroundOnly } : { enabled });
    } catch {
        // 未対応の版では端末の向きとバーはそのまま。画面いっぱいの表示は CSS 側で行う。
    }
}

/** ネイティブライブの最新位置へ移動する。 */
export function syncNativeLive(): Promise<void> {
    return EpgsNativePlayer.syncLive();
}

/** ネイティブ再生の速度を変更する。 */
export function setNativeRate(rate: number): Promise<void> {
    return EpgsNativePlayer.setRate({ rate });
}

/** ネイティブプレイヤーの音量を 0〜1 で変更する。 */
export function setNativeVolume(volume: number): Promise<void> {
    return EpgsNativePlayer.setVolume({ volume });
}

/**
 * 再生時計を取得する
 * @return Promise<NativePlayerClock> 再生時計
 */
export function getNativeClock(): Promise<NativePlayerClock> {
    return EpgsNativePlayer.getClock();
}

/**
 * 映像・デコーダの統計を取得する
 * @return Promise<NativePlayerStats> 統計
 */
export function getNativeStats(): Promise<NativePlayerStats> {
    return EpgsNativePlayer.getStats();
}

/** ネイティブ映像の現在フレームを取得する。 */
export function captureNativeFrame(options: NativeCaptureOptions = {}): Promise<NativeCaptureResult> {
    return EpgsNativePlayer.captureFrame(options);
}

/**
 * プレイヤーを解放し、映像の描画先を外す
 * @return Promise<void>
 */
export function releaseNativePlayer(): Promise<void> {
    return EpgsNativePlayer.release();
}

/**
 * `state` イベントを購読する
 * @param listener: (state: NativePlayerState) => void 受け取り関数
 * @return Promise<PluginListenerHandle> 購読解除用のハンドル
 */
export function onNativeState(listener: (state: NativePlayerState) => void): Promise<PluginListenerHandle> {
    return EpgsNativePlayer.addListener('state', data => listener((data as { state: NativePlayerState }).state));
}

/**
 * `clock` イベント (1 秒ごと) を購読する
 * @param listener: (clock: NativePlayerClock) => void 受け取り関数
 * @return Promise<PluginListenerHandle> 購読解除用のハンドル
 */
export function onNativeClock(listener: (clock: NativePlayerClock) => void): Promise<PluginListenerHandle> {
    return EpgsNativePlayer.addListener('clock', data => listener(data as NativePlayerClock));
}

/**
 * `error` イベントを購読する
 * @param listener: (error: NativePlayerError) => void 受け取り関数
 * @return Promise<PluginListenerHandle> 購読解除用のハンドル
 */
export function onNativeError(listener: (error: NativePlayerError) => void): Promise<PluginListenerHandle> {
    return EpgsNativePlayer.addListener('error', data => listener(data as NativePlayerError));
}

/**
 * `timedMetadata` イベント (HLS に埋め込まれた ID3 PRIV。ARIB 字幕など) の 1 件。
 * time は再生時刻 (秒)、data は PRIV の中身 (owner + 0x00 + private data) または ID3 タグ全体の base64
 */
export interface NativeTimedMetadata {
    time: number;
    data: string;
}

/**
 * `timedMetadata` イベントを購読する。字幕の描画に使う。
 * @param listener: (metadata: NativeTimedMetadata) => void 受け取り関数
 * @return Promise<PluginListenerHandle> 購読解除用のハンドル
 */
export function onNativeTimedMetadata(listener: (metadata: NativeTimedMetadata) => void): Promise<PluginListenerHandle> {
    return EpgsNativePlayer.addListener('timedMetadata', data => listener(data as NativeTimedMetadata));
}

/**
 * PiP の出入り (`pip` イベント) を購読する。iOS の AVPictureInPictureController が出す値を受ける。
 * @param listener: (data: unknown) => void 受け取り関数 (値は `{ active }`)
 * @return Promise<PluginListenerHandle> 購読解除用のハンドル
 */
export function onNativePlayerPictureInPicture(listener: (data: unknown) => void): Promise<PluginListenerHandle> {
    return EpgsNativePlayer.addListener('pip', listener);
}
