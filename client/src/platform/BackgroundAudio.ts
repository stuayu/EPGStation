import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import type { BackgroundAudioBitrate } from './backgroundAudioUtils';

export interface PlaybackContext {
    kind: 'live' | 'recorded';
    audioPath: string;
    positionSec?: number;
    title: string;
    subtitle?: string;
}
export interface BackgroundAudioOptions { enabled: boolean; bitrate: BackgroundAudioBitrate }
export interface BackgroundAudioStats { videoBytes: number; audioBytes: number; otherBytes: number; audioOnly: boolean }
export interface BackgroundAudioPlugin {
    setPlaybackContext(context: PlaybackContext): Promise<void>;
    setPlaybackPaused(state: { paused: boolean }): Promise<void>;
    updatePosition(position: { positionSec: number }): Promise<void>;
    clearPlaybackContext(): Promise<void>;
    setOptions(options: BackgroundAudioOptions): Promise<void>;
    getStats(): Promise<BackgroundAudioStats>;
    addListener(event: 'resumeVideo', listener: (event: { positionSec?: number }) => void): Promise<PluginListenerHandle>;
    addListener(event: 'audioOnlyStarted', listener: () => void): Promise<PluginListenerHandle>;
}

const noop: BackgroundAudioPlugin = {
    async setPlaybackContext() {},
    async setPlaybackPaused() {},
    async updatePosition() {},
    async clearPlaybackContext() {},
    async setOptions() {},
    async getStats() { return { videoBytes: 0, audioBytes: 0, otherBytes: 0, audioOnly: false }; },
    async addListener() { return { async remove() {} }; },
};

export const BackgroundAudio: BackgroundAudioPlugin = Capacitor.isNativePlatform()
    ? registerPlugin<BackgroundAudioPlugin>('EpgsBackgroundAudio') : noop;
