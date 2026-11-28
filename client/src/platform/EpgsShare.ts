import { Capacitor, registerPlugin } from '@capacitor/core';

export interface ShareImageOptions {
    dataUrl: string;
    fileName: string;
    text?: string;
}

export interface EpgsSharePlugin {
    saveImage(options: Omit<ShareImageOptions, 'text'>): Promise<{ uri: string }>;
    shareImage(options: ShareImageOptions): Promise<{ completed: boolean }>;
}

const unavailable: EpgsSharePlugin = {
    async saveImage() { throw new Error('Native image saving is unavailable on Web'); },
    async shareImage() { throw new Error('Native image sharing is unavailable on Web'); },
};

export const EpgsShare: EpgsSharePlugin = Capacitor.isNativePlatform() ? registerPlugin<EpgsSharePlugin>('EpgsShare') : unavailable;
